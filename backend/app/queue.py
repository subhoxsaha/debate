"""Persistent background job queue for DEBATE AI debates and E1-E6 benchmark suites."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
from typing import Any
from uuid import uuid4

from backend.app.engine.graph import DebateOrchestrator
from backend.app.schemas import (
    AgentSelectionDecision,
    BenchmarkJobRecord,
    BenchmarkRunRequest,
    DebateJobRecord,
    DebateRequest,
    DebateSession,
    StructuredArgument,
)
from backend.app.storage import DebateRepository
from benchmarks.experiments import run_experiment_suite

logger = logging.getLogger(__name__)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class BackgroundJobQueue:
    """Manages FIFO background execution queues for debates and benchmarks with DB persistence and WS fan-out."""

    def __init__(self, repo: DebateRepository, orchestrator: DebateOrchestrator) -> None:
        self.repo = repo
        self.orchestrator = orchestrator

        self._debate_queue: asyncio.Queue[str] | None = None
        self._benchmark_queue: asyncio.Queue[str] | None = None
        self._debate_worker_task: asyncio.Task[None] | None = None
        self._benchmark_worker_task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

        self._jobs: dict[str, DebateJobRecord] = {}
        self._session_to_job: dict[str, str] = {}
        self._pending_debate_requests: dict[str, DebateRequest] = {}
        self._debate_order: list[str] = []
        self._active_debate_job_id: str | None = None
        self._active_debate_task: asyncio.Task[DebateSession] | None = None

        self._benchmark_jobs: dict[str, BenchmarkJobRecord] = {}
        self._pending_benchmark_requests: dict[str, BenchmarkRunRequest] = {}
        self._benchmark_order: list[str] = []
        self._active_benchmark_job_id: str | None = None
        self._active_benchmark_task: asyncio.Task[dict[str, Any]] | None = None

        self._subscribers: dict[str, set[asyncio.Queue[dict[str, Any]]]] = {}
        self._stale_recovered = False

    def recover_stale_on_startup(self) -> None:
        if self._stale_recovered:
            return
        self._stale_recovered = True
        try:
            recovered = self.repo.mark_stale_jobs_interrupted()
            if recovered:
                logger.info("Marked %d interrupted job(s) from previous run as failed.", recovered)
        except Exception as exc:
            logger.warning("Failed recovering stale jobs: %s", exc)

    def ensure_started(self) -> None:
        self.recover_stale_on_startup()
        loop = asyncio.get_running_loop()
        if self._loop is not loop:
            self._loop = loop
            self._debate_queue = asyncio.Queue()
            self._benchmark_queue = asyncio.Queue()
            self._debate_worker_task = None
            self._benchmark_worker_task = None

        if self._debate_worker_task is None or self._debate_worker_task.done():
            self._debate_worker_task = loop.create_task(self._debate_worker_loop(), name="debate-queue-worker")
        if self._benchmark_worker_task is None or self._benchmark_worker_task.done():
            self._benchmark_worker_task = loop.create_task(
                self._benchmark_worker_loop(), name="benchmark-queue-worker"
            )

    def _recompute_debate_positions(self) -> None:
        pos = 1
        for jid in list(self._debate_order):
            job = self._jobs.get(jid)
            if job is None:
                continue
            if job.status == "queued":
                job.queue_position = pos
                pos += 1
                self.repo.save_debate_job(job)
            elif job.status == "running":
                job.queue_position = 0
                self.repo.save_debate_job(job)

    def _recompute_benchmark_positions(self) -> None:
        pos = 1
        for jid in list(self._benchmark_order):
            job = self._benchmark_jobs.get(jid)
            if job is None:
                continue
            if job.status == "queued":
                job.queue_position = pos
                pos += 1
                self.repo.save_benchmark_job(job)
            elif job.status == "running":
                job.queue_position = 0
                self.repo.save_benchmark_job(job)

    def _broadcast(self, session_id: str, event: dict[str, Any]) -> None:
        subs = self._subscribers.get(session_id)
        if not subs:
            return
        dead: list[asyncio.Queue[dict[str, Any]]] = []
        for q in list(subs):
            try:
                q.put_nowait(event)
            except Exception:
                dead.append(q)
        for q in dead:
            subs.discard(q)

    def _record_event(self, job: DebateJobRecord, event_type: str, data: dict[str, Any], *, persist: bool = False) -> dict[str, Any]:
        seq = (job.events[-1].get("seq", -1) + 1) if job.events else 0
        envelope = {"type": event_type, "data": data, "seq": seq}
        job.events.append(envelope)
        if len(job.events) > 300:
            # Retain head context events + recent tail if unusually large
            job.events = job.events[:4] + job.events[-250:]

        if event_type == "phase_started":
            job.phase = data.get("phase")
            job.phase_label = str(data.get("label") or "")
        elif event_type == "selection":
            job.selection = AgentSelectionDecision.model_validate(data)
        elif event_type == "verification_checks":
            job.verification_checks = list(data.get("checks") or [])
        elif event_type == "agent_thinking":
            job.thinking_agent = data
            job.live_tokens = int(data.get("tokens_done") or job.live_tokens)
            job.live_calls = int(data.get("calls_done") or job.live_calls)
        elif event_type == "argument":
            job.thinking_agent = None
            arg = StructuredArgument.model_validate(data)
            job.live_args.append(arg)
            job.live_tokens += arg.tokens_used
            job.live_calls += 1
        elif event_type == "fallback_notice":
            msg = str(data.get("message") or data.get("reason") or "Fallback activated")
            if msg not in job.fallback_notices:
                job.fallback_notices.append(msg)

        if persist:
            self.repo.save_debate_job(job)

        self._broadcast(job.session_id, envelope)
        return envelope

    async def enqueue_debate(self, request: DebateRequest, *, session_id: str | None = None) -> DebateJobRecord:
        self.ensure_started()
        assert self._debate_queue is not None

        job_id = f"deb_{str(uuid4())[:8]}"
        sid = session_id or str(uuid4())[:12]
        queued_ahead = sum(
            1 for jid in self._debate_order if self._jobs.get(jid) and self._jobs[jid].status == "queued"
        )

        # Persist initial pending session immediately so REST GET /api/debates/{session_id} works right away
        init_session = DebateSession(session_id=sid, request=request, status="pending")
        self.repo.save_session(init_session)

        job = DebateJobRecord(
            job_id=job_id,
            session_id=sid,
            status="queued",
            queue_position=queued_ahead + 1,
            question=request.question,
            mode=request.mode.value,
            model_strategy=request.model_strategy.value,
            phase="queued",
            phase_label=f"Queued (#{queued_ahead + 1})" if (self._active_debate_job_id or queued_ahead > 0) else "Starting...",
        )
        self._jobs[job_id] = job
        self._session_to_job[sid] = job_id
        self._pending_debate_requests[job_id] = request
        self._debate_order.append(job_id)

        self._record_event(
            job,
            "queued",
            {"job_id": job_id, "session_id": sid, "queue_position": job.queue_position},
            persist=True,
        )
        await self._debate_queue.put(job_id)
        return job

    async def _run_single_debate(self, job_id: str) -> None:
        job = self._jobs.get(job_id)
        req = self._pending_debate_requests.pop(job_id, None)
        if job is None or req is None or job.status == "cancelled":
            return

        self._active_debate_job_id = job_id
        job.status = "running"
        job.queue_position = 0
        job.started_at = _utc_now()
        job.phase = "classify"
        job.phase_label = "Initializing pipeline..."
        self._recompute_debate_positions()
        self._record_event(
            job,
            "session_started",
            {"session_id": job.session_id, "job_id": job.job_id},
            persist=True,
        )

        async def _emit(event: dict[str, Any]) -> None:
            etype = str(event.get("type") or "log")
            edata = event.get("data") or {}
            should_persist = etype in (
                "phase_started",
                "selection",
                "verification_checks",
                "argument",
                "round_complete",
                "judge",
                "synthesis",
                "fallback_notice",
            )
            self._record_event(job, etype, edata, persist=should_persist)

        try:
            task = asyncio.create_task(
                self.orchestrator.run(req, session_id=job.session_id, emit=_emit, persist=True)
            )
            self._active_debate_task = task
            session = await task
            job.session = session
            job.thinking_agent = None
            job.completed_at = _utc_now()
            if session.status == "completed":
                job.status = "completed"
                job.phase = "synthesize"
                job.phase_label = "Completed"
                self._record_event(job, "completed", session.model_dump(), persist=True)
            elif session.status == "cancelled":
                job.status = "cancelled"
                job.error = session.error or "Cancelled by user."
                job.phase_label = "Cancelled"
                self._record_event(job, "cancelled", {"job_id": job.job_id, "session_id": job.session_id, "message": job.error}, persist=True)
            else:
                job.status = "failed"
                job.error = session.error or "Debate execution failed."
                job.phase_label = "Failed"
                self._record_event(job, "error", {"message": job.error}, persist=True)
        except asyncio.CancelledError:
            job.status = "cancelled"
            job.thinking_agent = None
            job.error = "Cancelled by user."
            job.phase_label = "Cancelled"
            job.completed_at = _utc_now()
            self._record_event(
                job,
                "cancelled",
                {"job_id": job.job_id, "session_id": job.session_id, "message": job.error},
                persist=True,
            )
        except Exception as exc:
            job.status = "failed"
            job.thinking_agent = None
            job.error = str(exc)
            job.phase_label = "Failed"
            job.completed_at = _utc_now()
            self._record_event(job, "error", {"message": job.error}, persist=True)
        finally:
            self._active_debate_task = None
            self._active_debate_job_id = None
            if job_id in self._debate_order:
                self._debate_order.remove(job_id)
            self._recompute_debate_positions()
            # Keep memory bounded: completed job snapshots live in DB; keep recent 30 in RAM
            if len(self._jobs) > 40:
                finished = [
                    jid
                    for jid, j in self._jobs.items()
                    if j.status in ("completed", "failed", "cancelled")
                ]
                for old_jid in finished[:-25]:
                    old = self._jobs.pop(old_jid, None)
                    if old:
                        self._session_to_job.pop(old.session_id, None)

    async def _debate_worker_loop(self) -> None:
        assert self._debate_queue is not None
        while True:
            job_id = await self._debate_queue.get()
            try:
                await self._run_single_debate(job_id)
            except Exception as exc:
                logger.exception("Unhandled error in debate queue worker for %s: %s", job_id, exc)
            finally:
                self._debate_queue.task_done()

    async def enqueue_benchmark(self, request: BenchmarkRunRequest) -> BenchmarkJobRecord:
        self.ensure_started()
        assert self._benchmark_queue is not None

        job_id = f"job_{str(uuid4())[:8]}"
        queued_ahead = sum(
            1 for jid in self._benchmark_order if self._benchmark_jobs.get(jid) and self._benchmark_jobs[jid].status == "queued"
        )
        bjob = BenchmarkJobRecord(
            job_id=job_id,
            status="queued",
            queue_position=queued_ahead + 1,
            dataset=request.dataset,
            model_strategy=request.model_strategy.value,
            token_budget=request.token_budget,
            progress=0.0,
            stage=f"Queued (#{queued_ahead + 1}) · {request.dataset.upper()}" if (self._active_benchmark_job_id or queued_ahead > 0) else f"Starting {request.dataset} ({request.model_strategy.value})...",
        )
        self._benchmark_jobs[job_id] = bjob
        self._pending_benchmark_requests[job_id] = request
        self._benchmark_order.append(job_id)
        self.repo.save_benchmark_job(bjob)
        await self._benchmark_queue.put(job_id)
        return bjob

    async def _run_single_benchmark(self, job_id: str) -> None:
        bjob = self._benchmark_jobs.get(job_id)
        req = self._pending_benchmark_requests.pop(job_id, None)
        if bjob is None or req is None or bjob.status == "cancelled":
            return

        self._active_benchmark_job_id = job_id
        bjob.status = "running"
        bjob.queue_position = 0
        bjob.started_at = _utc_now()
        bjob.stage = f"Starting {req.dataset} ({req.model_strategy.value})..."
        self._recompute_benchmark_positions()
        self.repo.save_benchmark_job(bjob)

        def _on_progress(progress: float, stage: str) -> None:
            bjob.progress = round(progress, 3)
            bjob.stage = stage
            self.repo.save_benchmark_job(bjob)

        try:
            task = asyncio.create_task(
                run_experiment_suite(
                    dataset=req.dataset,
                    experiments=req.experiments,
                    token_budget=req.token_budget,
                    max_items_per_dataset=req.max_items_per_dataset,
                    model_strategy=req.model_strategy,
                    api_config=req.api_config,
                    progress_callback=_on_progress,
                    repo=self.repo,
                )
            )
            self._active_benchmark_task = task
            res = await task
            bjob.status = "completed"
            bjob.progress = 1.0
            bjob.stage = "Completed"
            bjob.result = res
            bjob.completed_at = _utc_now()
        except asyncio.CancelledError:
            bjob.status = "cancelled"
            bjob.stage = "Cancelled"
            bjob.error = "Cancelled by user."
            bjob.completed_at = _utc_now()
        except Exception as exc:
            bjob.status = "failed"
            bjob.stage = "Failed"
            bjob.error = str(exc)
            bjob.completed_at = _utc_now()
        finally:
            self._active_benchmark_task = None
            self._active_benchmark_job_id = None
            if job_id in self._benchmark_order:
                self._benchmark_order.remove(job_id)
            self._recompute_benchmark_positions()
            self.repo.save_benchmark_job(bjob)

    async def _benchmark_worker_loop(self) -> None:
        assert self._benchmark_queue is not None
        while True:
            job_id = await self._benchmark_queue.get()
            try:
                await self._run_single_benchmark(job_id)
            except Exception as exc:
                logger.exception("Unhandled error in benchmark queue worker for %s: %s", job_id, exc)
            finally:
                self._benchmark_queue.task_done()

    def get_debate_job(self, job_id: str) -> DebateJobRecord | None:
        return self._jobs.get(job_id) or self.repo.get_debate_job(job_id)

    def get_debate_job_by_session(self, session_id: str) -> DebateJobRecord | None:
        jid = self._session_to_job.get(session_id)
        if jid and jid in self._jobs:
            return self._jobs[jid]
        return self.repo.get_debate_job_by_session(session_id)

    def list_debate_jobs(self, limit: int = 30) -> list[DebateJobRecord]:
        merged: dict[str, DebateJobRecord] = {j.job_id: j for j in self.repo.list_debate_jobs(limit=limit)}
        for jid, j in self._jobs.items():
            merged[jid] = j
        items = sorted(merged.values(), key=lambda x: x.created_at, reverse=True)
        return items[:limit]

    def get_benchmark_job(self, job_id: str) -> BenchmarkJobRecord | None:
        return self._benchmark_jobs.get(job_id) or self.repo.get_benchmark_job(job_id)

    def list_benchmark_jobs(self, limit: int = 20) -> list[BenchmarkJobRecord]:
        merged: dict[str, BenchmarkJobRecord] = {
            j.job_id: j for j in self.repo.list_benchmark_jobs(limit=limit)
        }
        for jid, j in self._benchmark_jobs.items():
            merged[jid] = j
        items = sorted(merged.values(), key=lambda x: x.created_at, reverse=True)
        return items[:limit]

    async def cancel_debate_job(self, job_id: str) -> DebateJobRecord | None:
        job = self.get_debate_job(job_id)
        if job is None:
            return None
        if job.status in ("completed", "failed", "cancelled"):
            return job
        if job.status == "queued":
            self._pending_debate_requests.pop(job_id, None)
            job.status = "cancelled"
            job.queue_position = 0
            job.phase_label = "Cancelled"
            job.error = "Cancelled by user."
            job.completed_at = _utc_now()
            if job_id in self._debate_order:
                self._debate_order.remove(job_id)
            self._recompute_debate_positions()
            sess = self.repo.get_session(job.session_id)
            if sess is not None:
                sess.status = "cancelled"
                sess.error = job.error
                sess.completed_at = job.completed_at
                self.repo.save_session(sess)
            self._record_event(
                job,
                "cancelled",
                {"job_id": job.job_id, "session_id": job.session_id, "message": job.error},
                persist=True,
            )
            return job
        if job.status == "running" and self._active_debate_job_id == job_id and self._active_debate_task is not None:
            self._active_debate_task.cancel()
            await asyncio.sleep(0.02)
            return self.get_debate_job(job_id)
        return job

    async def cancel_benchmark_job(self, job_id: str) -> BenchmarkJobRecord | None:
        bjob = self.get_benchmark_job(job_id)
        if bjob is None:
            return None
        if bjob.status in ("completed", "failed", "cancelled"):
            return bjob
        if bjob.status == "queued":
            self._pending_benchmark_requests.pop(job_id, None)
            bjob.status = "cancelled"
            bjob.queue_position = 0
            bjob.stage = "Cancelled"
            bjob.error = "Cancelled by user."
            bjob.completed_at = _utc_now()
            if job_id in self._benchmark_order:
                self._benchmark_order.remove(job_id)
            self._recompute_benchmark_positions()
            self.repo.save_benchmark_job(bjob)
            return bjob
        if (
            bjob.status == "running"
            and self._active_benchmark_job_id == job_id
            and self._active_benchmark_task is not None
        ):
            self._active_benchmark_task.cancel()
            await asyncio.sleep(0.02)
            return self.get_benchmark_job(job_id)
        return bjob

    def subscribe(
        self, session_id: str, from_seq: int = 0
    ) -> tuple[list[dict[str, Any]], asyncio.Queue[dict[str, Any]] | None, DebateJobRecord | None]:
        job = self.get_debate_job_by_session(session_id)
        if job is None:
            return [], None, None
        replay = [ev for ev in job.events if int(ev.get("seq", 0)) >= from_seq]
        if job.status in ("queued", "running"):
            q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
            self._subscribers.setdefault(session_id, set()).add(q)
            return replay, q, job
        return replay, None, job

    def unsubscribe(self, session_id: str, q: asyncio.Queue[dict[str, Any]] | None) -> None:
        if q is None:
            return
        subs = self._subscribers.get(session_id)
        if subs:
            subs.discard(q)
            if not subs:
                self._subscribers.pop(session_id, None)
