"""Persistence repository for debate sessions, adaptive policy stats, and benchmark runs."""

from __future__ import annotations

import json
import logging
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlsplit

from backend.app.config import get_settings
from backend.app.schemas import DebateSession, ExperimentSummary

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
    """Dual-backend repository: PostgreSQL when DSN is valid/reachable, otherwise SQLite."""

    def __init__(self, db_path: str | None = None, postgres_dsn: str | None = None) -> None:
        settings = get_settings()
        raw_dsn = postgres_dsn or settings.postgres_dsn or os.getenv("DATABASE_URL")
        self.db_path = db_path or settings.database_path
        self.postgres_error: str | None = None
        self.postgres_dsn: str | None = None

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

        Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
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
        else:
            conn = sqlite3.connect(self.db_path)
            conn.row_factory = sqlite3.Row
            try:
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

    def save_session(self, session: DebateSession) -> None:
        # Never persist user-supplied raw API keys into SQLite/PostgreSQL
        if session.request.api_config and session.request.api_config.api_key:
            safe_session = session.model_copy(deep=True)
            safe_session.request.api_config.api_key = "***"
            payload = safe_session.model_dump_json()
        else:
            payload = session.model_dump_json()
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

    def list_sessions(self, limit: int = 25) -> list[DebateSession]:
        with self._connect() as conn:
            rows = conn.execute(
                self._p("SELECT payload_json FROM debate_sessions ORDER BY created_at DESC LIMIT ?"),
                (limit,),
            ).fetchall()
        return [DebateSession.model_validate_json(r["payload_json"]) for r in rows]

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
