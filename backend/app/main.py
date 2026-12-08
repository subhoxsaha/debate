"""FastAPI + WebSocket server for DEBATE AI (with unified static frontend serving)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.app.config import get_settings
from backend.app.engine.graph import DebateOrchestrator
from backend.app.models.api_adapter import OpenAICompatibleAdapter
from backend.app.models.registry import FREE_LLM_PRESETS, inspect_runtime_capabilities
from backend.app.schemas import (
    AgentRole,
    ApiOverrideConfig,
    BenchmarkRunRequest,
    DebateRequest,
    DebateSession,
)
from backend.app.storage import DebateRepository
from benchmarks.experiments import run_experiment_suite

settings = get_settings()
repo = DebateRepository()
orchestrator = DebateOrchestrator(repo=repo)

cors_origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()] or ["*"]

app = FastAPI(title=settings.app_name, version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=cors_origins != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "app": settings.app_name,
        "default_model_strategy": settings.model_strategy,
        "local_model_id": settings.local_model_id,
        "local_quantization_4bit": settings.local_quantization_4bit,
        "storage_backend": repo.backend,
        "storage_warning": repo.postgres_error,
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
    allowed_urls = {p["base_url"].rstrip("/") for p in FREE_LLM_PRESETS}
    allowed_models = {m["id"] for p in FREE_LLM_PRESETS for m in p["models"]}
    if cfg.base_url.rstrip("/") not in allowed_urls or cfg.model not in allowed_models:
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
            "model": cfg.model,
            "latency_ms": resp.latency_ms,
        }
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"API connection failed: {exc}") from exc


@app.post("/api/debates", response_model=DebateSession)
async def create_and_run_debate(req: DebateRequest) -> DebateSession:
    """Run a debate synchronously and return the full session payload."""
    return await orchestrator.run(req)


@app.get("/api/debates", response_model=list[DebateSession])
async def list_debates(limit: int = 20) -> list[DebateSession]:
    return repo.list_sessions(limit=limit)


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


@app.get("/api/benchmarks/runs")
async def list_benchmark_runs(limit: int = 10) -> list[dict[str, Any]]:
    return repo.list_benchmark_runs(limit=limit)


@app.websocket("/ws/debates")
async def debate_websocket(websocket: WebSocket) -> None:
    """Stream real-time agent selection, structured arguments, rounds, judge verdict, and synthesis."""
    await websocket.accept()
    try:
        raw_payload = await websocket.receive_json()
        req = DebateRequest.model_validate(raw_payload)
        session_id = str(uuid4())[:12]

        await websocket.send_json({"type": "session_started", "data": {"session_id": session_id}})

        async def emit(event: dict[str, Any]) -> None:
            await websocket.send_json(event)
            await asyncio.sleep(0.02)

        session = await orchestrator.run(req, session_id=session_id, emit=emit, persist=True)
        await websocket.send_json({"type": "completed", "data": session.model_dump()})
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
        candidate = _dist_dir / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(_dist_dir / "index.html"))
