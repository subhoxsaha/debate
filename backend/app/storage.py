"""Persistence repository for debate sessions, adaptive policy stats, and benchmark runs."""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import tempfile
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlsplit

from backend.app.config import get_settings
from backend.app.schemas import (
    BenchmarkJobRecord,
    DebateJobRecord,
    DebateSession,
    ExperimentSummary,
)

logger = logging.getLogger(__name__)


def _clean_dsn(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip()
    if cleaned.lower().startswith("psql "):
        cleaned = cleaned[5:].strip()
    cleaned = cleaned.strip('"').strip("'").strip()
    if not cleaned:
        return None
    if cleaned.startswith("postgres://"):
        cleaned = "postgresql://" + cleaned[len("postgres://") :]
    parsed = urlsplit(cleaned)
    host = parsed.hostname or ""
    if not host or any(len(lbl) == 0 or len(lbl) > 63 for lbl in host.split(".")):
        raise ValueError(
            "Invalid PostgreSQL DSN hostname. Check DEBATE_POSTGRES_DSN / DATABASE_URL "
            "(ensure no surrounding quotes, no '...' placeholder, and URL-encode special characters like '@' as '%40' in passwords)."
        )
    return cleaned


class DebateRepository:
    """Resilient repository: PostgreSQL -> configured SQLite -> /tmp SQLite -> in-memory SQLite fallback."""

    def __init__(self, db_path: str | None = None, postgres_dsn: str | None = None) -> None:
        settings = get_settings()
        raw_dsn = postgres_dsn or settings.postgres_dsn or os.getenv("DATABASE_URL")
        self.db_path = db_path or settings.database_path
        self.postgres_error: str | None = None
        self.postgres_dsn: str | None = None
        self._sqlite_lock = threading.RLock()
        self._mem_conn: sqlite3.Connection | None = None

        try:
            self.postgres_dsn = _clean_dsn(raw_dsn)
        except ValueError as exc:
            self.postgres_error = str(exc)
            logger.warning("Falling back to SQLite: %s", exc)

        self.backend = "postgres" if self.postgres_dsn else "sqlite"

        if self.backend == "postgres":
            try:
                self._init_schema()
                return
            except Exception as exc:
                self.postgres_error = f"PostgreSQL connection failed ({exc}); using local SQLite fallback."
                logger.warning(self.postgres_error)
                self.postgres_dsn = None
                self.backend = "sqlite"

        # Tier 2: configured SQLite path -> Tier 3: /tmp SQLite -> Tier 4: :memory: SQLite
        try:
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
            self._init_schema()
        except Exception as exc:
            tmp_path = str(Path(tempfile.gettempdir()) / "debate_ai_fallback.db")
            try:
                logger.warning("Primary SQLite path %s failed (%s); falling back to %s", self.db_path, exc, tmp_path)
                self.db_path = tmp_path
                self._init_schema()
            except Exception as tmp_exc:
                logger.warning("Fallback SQLite path %s failed (%s); using in-memory SQLite", tmp_path, tmp_exc)
                self.backend = "memory"
                self.db_path = ":memory:"
                self._mem_conn = sqlite3.connect(":memory:", check_same_thread=False)
                self._mem_conn.row_factory = sqlite3.Row
                self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[Any]:
        if self.backend == "postgres":
            try:
                import psycopg
                from psycopg.rows import dict_row
            except ImportError as exc:
                raise RuntimeError(
                    "PostgreSQL DSN configured, but `psycopg` is not installed. "
                    "Install with: pip install 'debate-ai[postgres]'"
                ) from exc
            with psycopg.connect(self.postgres_dsn, row_factory=dict_row) as conn:
                yield conn
        elif self.backend == "memory":
            assert self._mem_conn is not None
            with self._sqlite_lock:
                yield self._mem_conn
                self._mem_conn.commit()
        else:
            with self._sqlite_lock:
                conn = sqlite3.connect(self.db_path, timeout=5.0, check_same_thread=False)
                conn.row_factory = sqlite3.Row
                try:
                    conn.execute("PRAGMA journal_mode=WAL")
                    conn.execute("PRAGMA busy_timeout=5000")
                    conn.execute("PRAGMA synchronous=NORMAL")
                    yield conn
                    conn.commit()
                finally:
                    conn.close()

    def _p(self, query: str) -> str:
        """Translate SQLite `?` placeholders to PostgreSQL `%s` when running against Postgres."""
        return query.replace("?", "%s") if self.backend == "postgres" else query

    def ping(self) -> bool:
        with self._connect() as conn:
            row = conn.execute("SELECT 1 AS ok").fetchone()
            return bool(row)

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS debate_sessions (
                    session_id TEXT PRIMARY KEY,
                    question TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS policy_arms (
                    arm_id TEXT PRIMARY KEY,
                    problem_type TEXT NOT NULL,
                    pulls INTEGER NOT NULL DEFAULT 0,
                    total_reward REAL NOT NULL DEFAULT 0.0,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS benchmark_runs (
                    run_id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    token_budget INTEGER NOT NULL,
                    summaries_json TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS debate_jobs (
                    job_id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS benchmark_jobs (
                    job_id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                )
                """
            )

    @staticmethod
    def _redact_session(session: DebateSession) -> DebateSession:
        if session.request.api_config and session.request.api_config.api_key:
            safe_session = session.model_copy(deep=True)
            if safe_session.request.api_config:
                safe_session.request.api_config.api_key = "***"
            return safe_session
        return session

    def save_session(self, session: DebateSession) -> None:
        # Never persist user-supplied raw API keys into SQLite/PostgreSQL
        payload = self._redact_session(session).model_dump_json()
        with self._connect() as conn:
            conn.execute(
                self._p(
                    """
                    INSERT INTO debate_sessions (session_id, question, mode, status, created_at, payload_json)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(session_id) DO UPDATE SET
                        status = excluded.status,
                        payload_json = excluded.payload_json
                    """
                ),
                (
                    session.session_id,
                    session.request.question,
                    session.request.mode.value,
                    session.status,
                    session.created_at,
                    payload,
                ),
            )

    def get_session(self, session_id: str) -> DebateSession | None:
        with self._connect() as conn:
            row = conn.execute(
                self._p("SELECT payload_json FROM debate_sessions WHERE session_id = ?"),
                (session_id,),
            ).fetchone()
        if row is None:
            return None
        return DebateSession.model_validate_json(row["payload_json"])

    def list_sessions(self, limit: int = 25, offset: int = 0) -> list[DebateSession]:
        with self._connect() as conn:
            rows = conn.execute(
                self._p("SELECT payload_json FROM debate_sessions ORDER BY created_at DESC LIMIT ? OFFSET ?"),
                (limit, offset),
            ).fetchall()
        return [DebateSession.model_validate_json(r["payload_json"]) for r in rows]

    def save_debate_job(self, job: DebateJobRecord) -> None:
        has_session_key = bool(
            job.session is not None and job.session.request.api_config and job.session.request.api_config.api_key
        )
        has_event_key = any(
            isinstance(ev.get("data"), dict)
            and isinstance(ev["data"].get("request"), dict)
            and isinstance(ev["data"]["request"].get("api_config"), dict)
            and bool(ev["data"]["request"]["api_config"].get("api_key"))
            for ev in job.events
        )
        if has_session_key or has_event_key:
            safe_job = job.model_copy(deep=True)
            if safe_job.session is not None:
                safe_job.session = self._redact_session(safe_job.session)
            for ev in safe_job.events:
                data = ev.get("data")
                if isinstance(data, dict) and isinstance(data.get("request"), dict):
                    cfg = data["request"].get("api_config")
                    if isinstance(cfg, dict) and cfg.get("api_key"):
                        cfg["api_key"] = "***"
        else:
            safe_job = job
        payload = safe_job.model_dump_json()
        with self._connect() as conn:
            conn.execute(
                self._p(
                    """
                    INSERT INTO debate_jobs (job_id, session_id, status, created_at, payload_json)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(job_id) DO UPDATE SET
                        status = excluded.status,
                        payload_json = excluded.payload_json
                    """
                ),
                (safe_job.job_id, safe_job.session_id, safe_job.status, safe_job.created_at, payload),
            )

    def get_debate_job(self, job_id: str) -> DebateJobRecord | None:
        with self._connect() as conn:
            row = conn.execute(
                self._p("SELECT payload_json FROM debate_jobs WHERE job_id = ?"),
                (job_id,),
            ).fetchone()
        if row is None:
            return None
        return DebateJobRecord.model_validate_json(row["payload_json"])

    def get_debate_job_by_session(self, session_id: str) -> DebateJobRecord | None:
        with self._connect() as conn:
            row = conn.execute(
                self._p("SELECT payload_json FROM debate_jobs WHERE session_id = ?"),
                (session_id,),
            ).fetchone()
        if row is None:
            return None
        return DebateJobRecord.model_validate_json(row["payload_json"])

    def list_debate_jobs(self, limit: int = 30) -> list[DebateJobRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                self._p("SELECT payload_json FROM debate_jobs ORDER BY created_at DESC LIMIT ?"),
                (limit,),
            ).fetchall()
        return [DebateJobRecord.model_validate_json(r["payload_json"]) for r in rows]

    def save_benchmark_job(self, job: BenchmarkJobRecord) -> None:
        payload = job.model_dump_json()
        with self._connect() as conn:
            conn.execute(
                self._p(
                    """
                    INSERT INTO benchmark_jobs (job_id, status, created_at, payload_json)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(job_id) DO UPDATE SET
                        status = excluded.status,
                        payload_json = excluded.payload_json
                    """
                ),
                (job.job_id, job.status, job.created_at, payload),
            )

    def get_benchmark_job(self, job_id: str) -> BenchmarkJobRecord | None:
        with self._connect() as conn:
            row = conn.execute(
                self._p("SELECT payload_json FROM benchmark_jobs WHERE job_id = ?"),
                (job_id,),
            ).fetchone()
        if row is None:
            return None
        return BenchmarkJobRecord.model_validate_json(row["payload_json"])

    def list_benchmark_jobs(self, limit: int = 20) -> list[BenchmarkJobRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                self._p("SELECT payload_json FROM benchmark_jobs ORDER BY created_at DESC LIMIT ?"),
                (limit,),
            ).fetchall()
        return [BenchmarkJobRecord.model_validate_json(r["payload_json"]) for r in rows]

    def mark_stale_jobs_interrupted(self) -> int:
        """Mark leftover queued/running jobs from an earlier process lifecycle as failed."""
        changed = 0
        now = datetime.now(timezone.utc).isoformat()
        for job in self.list_debate_jobs(limit=50):
            if job.status in ("queued", "running"):
                job.status = "failed"
                job.queue_position = 0
                job.error = job.error or "Server restarted before job completed."
                job.completed_at = now
                if job.session is not None and job.session.status in ("pending", "running"):
                    job.session.status = "failed"
                    job.session.error = job.error
                    job.session.completed_at = now
                    self.save_session(job.session)
                self.save_debate_job(job)
                changed += 1
        for bjob in self.list_benchmark_jobs(limit=50):
            if bjob.status in ("queued", "running"):
                bjob.status = "failed"
                bjob.queue_position = 0
                bjob.stage = "Interrupted by server restart"
                bjob.error = bjob.error or "Server restarted before benchmark job completed."
                bjob.completed_at = now
                self.save_benchmark_job(bjob)
                changed += 1
        return changed

    def get_policy_arm(self, arm_id: str) -> tuple[int, float]:
        with self._connect() as conn:
            row = conn.execute(
                self._p("SELECT pulls, total_reward FROM policy_arms WHERE arm_id = ?"),
                (arm_id,),
            ).fetchone()
        if row is None:
            return 0, 0.0
        return int(row["pulls"]), float(row["total_reward"])

    def list_policy_arms(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT arm_id, problem_type, pulls, total_reward, updated_at FROM policy_arms ORDER BY arm_id"
            ).fetchall()
        return [
            {
                "arm_id": r["arm_id"],
                "problem_type": r["problem_type"],
                "pulls": int(r["pulls"]),
                "avg_reward": round(float(r["total_reward"]) / max(int(r["pulls"]), 1), 4),
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    def update_policy_arm(self, arm_id: str, problem_type: str, reward: float, updated_at: str) -> None:
        with self._connect() as conn:
            conn.execute(
                self._p(
                    """
                    INSERT INTO policy_arms (arm_id, problem_type, pulls, total_reward, updated_at)
                    VALUES (?, ?, 1, ?, ?)
                    ON CONFLICT(arm_id) DO UPDATE SET
                        pulls = policy_arms.pulls + 1,
                        total_reward = policy_arms.total_reward + excluded.total_reward,
                        updated_at = excluded.updated_at
                    """
                ),
                (arm_id, problem_type, reward, updated_at),
            )

    def save_benchmark_run(self, run_id: str, created_at: str, token_budget: int, summaries: list[ExperimentSummary]) -> None:
        encoded = json.dumps([s.model_dump() for s in summaries])
        with self._connect() as conn:
            conn.execute(
                self._p(
                    """
                    INSERT INTO benchmark_runs (run_id, created_at, token_budget, summaries_json)
                    VALUES (?, ?, ?, ?)
                    """
                ),
                (run_id, created_at, token_budget, encoded),
            )

    def list_benchmark_runs(self, limit: int = 10) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                self._p(
                    "SELECT run_id, created_at, token_budget, summaries_json FROM benchmark_runs ORDER BY created_at DESC LIMIT ?"
                ),
                (limit,),
            ).fetchall()
        return [
            {
                "run_id": r["run_id"],
                "created_at": r["created_at"],
                "token_budget": int(r["token_budget"]),
                "summaries": json.loads(r["summaries_json"]),
            }
            for r in rows
        ]
