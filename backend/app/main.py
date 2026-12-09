"""FastAPI + WebSocket server for DEBATE AI (production web-service ready)."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.app.config import get_settings
from backend.app.engine.graph import DebateOrchestrator
from backend.app.models.api_adapter import OpenAICompatibleAdapter
from backend.app.models.registry import FREE_LLM_PRESETS, inspect_runtime_capabilities
from backend.app.queue import BackgroundJobQueue
from backend.app.schemas import (
    AgentRole,
    ApiOverrideConfig,
    BenchmarkJobRecord,
    BenchmarkRunRequest,
    DebateJobRecord,
    DebateRequest,
    DebateSession,
)
from backend.app.storage import DebateRepository
from benchmarks.experiments import run_experiment_suite

settings = get_settings()
repo = DebateRepository()
orchestrator = DebateOrchestrator(repo=repo)
job_queue = BackgroundJobQueue(repo=repo, orchestrator=orchestrator)

cors_origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()] or ["*"]


@asynccontextmanager
async def lifespan(_app: FastAPI):
    job_queue.ensure_started()
    yield


app = FastAPI(title=settings.app_name, version="0.2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=cors_origins != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health() -> dict[str, Any]:
    debate_jobs = job_queue.list_debate_jobs(limit=25)
    bench_jobs = job_queue.list_benchmark_jobs(limit=15)
    return {
        "status": "ok",
        "app": settings.app_name,
        "default_model_strategy": settings.model_strategy,
        "local_model_id": settings.local_model_id,
        "local_quantization_4bit": settings.local_quantization_4bit,
        "storage_backend": repo.backend,
        "storage_warning": repo.postgres_error,
        "queued_debates": sum(1 for j in debate_jobs if j.status == "queued"),
        "running_debates": sum(1 for j in debate_jobs if j.status == "running"),
        "active_benchmarks": sum(1 for j in bench_jobs if j.status in ("queued", "running")),
    }


@app.get("/api/ready")
async def readiness() -> dict[str, Any]:
    if not repo.ping():
        raise HTTPException(status_code=503, detail="Database readiness check failed")
    return {
        "status": "ready",
        "storage_backend": repo.backend,
        "storage_warning": repo.postgres_error,
    }


@app.get("/api/models/status")
async def models_status() -> dict[str, Any]:
    """Return real GPU, local HF, API, Ollama, and package readiness."""
    return await inspect_runtime_capabilities()


@app.post("/api/models/test")
async def test_free_api_connection(cfg: ApiOverrideConfig) -> dict[str, Any]:
    """Verify a frontend-supplied free LLM API key and preset model."""
    preset = next((p for p in FREE_LLM_PRESETS if p["base_url"].rstrip("/") == cfg.base_url.rstrip("/")), None)
    allowed_models = {m["id"] for p in FREE_LLM_PRESETS for m in p["models"]}
    is_discovered_gemini = preset is not None and preset["id"] == "gemini" and cfg.model.startswith("gemini-")
    if preset is None or (cfg.model not in allowed_models and not is_discovered_gemini):
        raise HTTPException(
            status_code=400,
            detail="Only pre-defined free LLM providers and models are permitted.",
        )

    adapter = OpenAICompatibleAdapter(
        base_url=cfg.base_url,
        api_key=cfg.api_key,
        model=cfg.model,
        timeout_seconds=15.0,
        max_retries=0,
        key_source="browser Free LLM API",
    )
    try:
        resp = await adapter.generate(
            role=AgentRole.PROPOSER,
            system_prompt="Reply briefly with OK.",
            user_prompt="Health check ping.",
            require_json=False,
        )
        return {
            "ok": True,
            "provider_id": cfg.provider_id,
            "model": adapter.model,
            "latency_ms": resp.latency_ms,
        }
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"API connection failed: {exc}") from exc


@app.post("/api/debates", response_model=DebateSession)
async def create_and_run_debate(req: DebateRequest) -> DebateSession:
    """Run a debate synchronously and return the full session payload."""
    return await orchestrator.run(req)


@app.post("/api/debates/jobs", response_model=DebateJobRecord)
async def enqueue_debate_job(req: DebateRequest) -> DebateJobRecord:
    """Enqueue a debate into the persistent background queue (continues even if user leaves screen)."""
    return await job_queue.enqueue_debate(req)


@app.get("/api/debates/jobs", response_model=list[DebateJobRecord])
async def list_debate_jobs(limit: int = 30) -> list[DebateJobRecord]:
    return job_queue.list_debate_jobs(limit=limit)


@app.get("/api/debates/jobs/{job_id}", response_model=DebateJobRecord)
async def get_debate_job(job_id: str) -> DebateJobRecord:
    job = job_queue.get_debate_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Debate job not found")
    return job


@app.post("/api/debates/jobs/{job_id}/cancel", response_model=DebateJobRecord)
async def cancel_debate_job(job_id: str) -> DebateJobRecord:
    job = await job_queue.cancel_debate_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Debate job not found")
    return job


@app.get("/api/debates", response_model=list[DebateSession])
async def list_debates(limit: int = 15, offset: int = 0) -> list[DebateSession]:
    return repo.list_sessions(limit=limit, offset=offset)


@app.get("/api/debates/{session_id}", response_model=DebateSession)
async def get_debate(session_id: str) -> DebateSession:
    session = repo.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Debate session not found")
    return session


@app.get("/api/policy/arms")
async def get_policy_arms() -> list[dict[str, Any]]:
    return repo.list_policy_arms()


@app.post("/api/benchmarks/run")
async def trigger_benchmark(req: BenchmarkRunRequest) -> dict[str, Any]:
    return await run_experiment_suite(
        dataset=req.dataset,
        experiments=req.experiments,
        token_budget=req.token_budget,
        max_items_per_dataset=req.max_items_per_dataset,
        model_strategy=req.model_strategy,
        api_config=req.api_config,
        repo=repo,
    )


@app.post("/api/benchmarks/jobs", response_model=BenchmarkJobRecord)
async def start_benchmark_job(req: BenchmarkRunRequest) -> BenchmarkJobRecord:
    """Enqueue E1-E6 benchmark suite into persistent background queue."""
    return await job_queue.enqueue_benchmark(req)


@app.get("/api/benchmarks/jobs", response_model=list[BenchmarkJobRecord])
async def list_benchmark_jobs(limit: int = 20) -> list[BenchmarkJobRecord]:
    return job_queue.list_benchmark_jobs(limit=limit)


@app.get("/api/benchmarks/jobs/{job_id}", response_model=BenchmarkJobRecord)
async def get_benchmark_job(job_id: str) -> BenchmarkJobRecord:
    job = job_queue.get_benchmark_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Benchmark job not found")
    return job


@app.post("/api/benchmarks/jobs/{job_id}/cancel", response_model=BenchmarkJobRecord)
async def cancel_benchmark_job(job_id: str) -> BenchmarkJobRecord:
    job = await job_queue.cancel_benchmark_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Benchmark job not found")
    return job


@app.get("/api/benchmarks/runs")
async def list_benchmark_runs(limit: int = 10) -> list[dict[str, Any]]:
    return repo.list_benchmark_runs(limit=limit)


async def _stream_session_events(websocket: WebSocket, session_id: str, from_seq: int = 0) -> None:
    """Replay buffered events and stream live events for a background debate job."""
    send_lock = asyncio.Lock()
    stop_heartbeat = asyncio.Event()

    async def safe_send(payload: dict[str, Any]) -> None:
        async with send_lock:
            await websocket.send_json(payload)

    async def heartbeat_loop() -> None:
        while not stop_heartbeat.is_set():
            try:
                await asyncio.wait_for(stop_heartbeat.wait(), timeout=12.0)
            except asyncio.TimeoutError:
                try:
                    await safe_send({"type": "heartbeat", "data": {"ts": datetime.now(timezone.utc).isoformat()}})
                except Exception:
                    break

    replay, sub_queue, job = job_queue.subscribe(session_id, from_seq=from_seq)
    if job is None:
        await safe_send({"type": "error", "data": {"message": f"Debate session {session_id} not found"}})
        await websocket.close()
        return

    hb_task = asyncio.create_task(heartbeat_loop())
    try:
        last_seq = from_seq - 1
        terminal_sent = False
        for ev in replay:
            await safe_send(ev)
            last_seq = max(last_seq, int(ev.get("seq", 0)))
            if ev.get("type") in ("completed", "error", "cancelled"):
                terminal_sent = True

        if terminal_sent:
            return

        if sub_queue is None:
            # Job already finished before subscribe or replay missed terminal event
            latest_job = job_queue.get_debate_job_by_session(session_id)
            if latest_job and latest_job.session and latest_job.status == "completed":
                await safe_send({"type": "completed", "data": latest_job.session.model_dump()})
            elif latest_job and latest_job.status == "cancelled":
                await safe_send({"type": "cancelled", "data": {"job_id": latest_job.job_id, "session_id": session_id, "message": latest_job.error or "Cancelled"}})
            elif latest_job and latest_job.status == "failed":
                await safe_send({"type": "error", "data": {"message": latest_job.error or "Debate failed"}})
            return

        while True:
            ev = await sub_queue.get()
            ev_seq = int(ev.get("seq", -1))
            if ev_seq >= 0 and ev_seq <= last_seq:
                continue
            if ev_seq >= 0:
                last_seq = ev_seq
            await safe_send(ev)
            if ev.get("type") in ("completed", "error", "cancelled"):
                break
    except WebSocketDisconnect:
        # Client disconnected; background job continues executing uninterrupted!
        return
    finally:
        stop_heartbeat.set()
        job_queue.unsubscribe(session_id, sub_queue)
        if not hb_task.done():
            hb_task.cancel()


@app.websocket("/ws/debates/{session_id}")
async def attach_debate_websocket(websocket: WebSocket, session_id: str, from_seq: int = Query(0, ge=0)) -> None:
    """Attach/re-attach to a queued, running, or completed debate session."""
    await websocket.accept()
    await _stream_session_events(websocket, session_id=session_id, from_seq=from_seq)


@app.websocket("/ws/debates")
async def debate_websocket(websocket: WebSocket) -> None:
    """Enqueue debate in background worker and stream telemetry until completion or client disconnect."""
    await websocket.accept()
    try:
        raw_payload = await websocket.receive_json()
        req = DebateRequest.model_validate(raw_payload)
        job = await job_queue.enqueue_debate(req)
        await _stream_session_events(websocket, session_id=job.session_id, from_seq=0)
    except WebSocketDisconnect:
        return
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "data": {"message": str(exc)}})
            await websocket.close()
        except Exception:
            pass


# Unified production serving: serve built React SPA if frontend/dist exists
_dist_dir = Path(settings.frontend_dist_dir)
if _dist_dir.is_dir():
    _assets_dir = _dist_dir / "assets"
    if _assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(_assets_dir)), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str) -> FileResponse:
        if full_path.startswith(("api/", "ws/")):
            raise HTTPException(status_code=404, detail="Endpoint not found")
        candidate = _dist_dir / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(_dist_dir / "index.html"))
