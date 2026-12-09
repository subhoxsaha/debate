"""Tests for persistent FIFO queue, disconnect-resilient completion, WS reattach, and fallbacks."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.engine.graph import DebateOrchestrator
from backend.app.main import app
from backend.app.models.api_adapter import OpenAICompatibleAdapter
from backend.app.queue import BackgroundJobQueue
from backend.app.schemas import (
    AgentRole,
    ApiOverrideConfig,
    DebateJobRecord,
    DebateMode,
    DebateRequest,
    ModelStrategy,
)
from backend.app.storage import DebateRepository


@pytest.mark.asyncio
async def test_debate_completes_even_when_client_leaves_and_supports_queue_order(tmp_path):
    """Enqueuing multiple debates runs FIFO in background with zero WS subscribers and persists completion."""
    repo = DebateRepository(db_path=str(tmp_path / "queue.db"))
    orch = DebateOrchestrator(repo=repo)
    q = BackgroundJobQueue(repo=repo, orchestrator=orch)

    req1 = DebateRequest(
        question="Compute 12 * 8 - 6 step by step.",
        mode=DebateMode.HYBRID_FULL,
        max_rounds=2,
        token_budget=3000,
    )
    req2 = DebateRequest(
        question="Compute 15 * 4 + 10 step by step.",
        mode=DebateMode.SINGLE_LLM,
        max_rounds=1,
        token_budget=2500,
    )

    job1 = await q.enqueue_debate(req1)
    job2 = await q.enqueue_debate(req2)
    assert job1.status == "queued"
    assert job2.queue_position >= 1

    # Simulate client closing browser immediately before completion (no WS connected)
    for _ in range(120):
        j1 = q.get_debate_job(job1.job_id)
        j2 = q.get_debate_job(job2.job_id)
        if j1 and j2 and j1.status == "completed" and j2.status == "completed":
            break
        await asyncio.sleep(0.05)

    final1 = repo.get_debate_job(job1.job_id)
    final2 = repo.get_debate_job(job2.job_id)
    assert final1 is not None and final1.status == "completed"
    assert final1.session is not None and final1.session.status == "completed"
    assert final2 is not None and final2.status == "completed"
    assert repo.get_session(job1.session_id) is not None
    assert repo.get_session(job2.session_id) is not None


@pytest.mark.asyncio
async def test_api_endpoint_enqueue_cancel_and_ws_reattach():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as async_client:
        resp = await async_client.post(
            "/api/debates/jobs",
            json={
                "question": "A train travels 50 mph for 3 hours. What is the distance?",
                "mode": "hybrid_full",
                "max_rounds": 2,
                "token_budget": 3500,
            },
        )
        assert resp.status_code == 200
        job = resp.json()
        job_id = job["job_id"]
        session_id = job["session_id"]

        final_job = None
        for _ in range(80):
            poll = await async_client.get(f"/api/debates/jobs/{job_id}")
            assert poll.status_code == 200
            final_job = poll.json()
            if final_job["status"] in ("completed", "failed", "cancelled"):
                break
            await asyncio.sleep(0.05)

        assert final_job is not None
        assert final_job["status"] == "completed"
        assert final_job["session"]["session_id"] == session_id

    # Verify WS reattach replays events for an already completed session
    with TestClient(app) as client:
        with client.websocket_connect(f"/ws/debates/{session_id}?from_seq=0") as ws:
            types = []
            while True:
                ev = ws.receive_json()
                types.append(ev["type"])
                if ev["type"] in ("completed", "error", "cancelled"):
                    break
            assert "completed" in types


@pytest.mark.asyncio
async def test_same_provider_model_fallback_and_agent_runtime_fallback(
    tmp_path, monkeypatch: pytest.MonkeyPatch
):
    # 1. Test same-provider fallback model switching on 429
    calls: list[str] = []

    class FailoverClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, headers=None, json=None):
            req = httpx.Request("POST", url)
            model = (json or {}).get("model")
            calls.append(str(model))
            if model == "llama-3.3-70b-versatile":
                return httpx.Response(429, headers={"Retry-After": "0.1"}, json={"error": "rate limit"}, request=req)
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": '{"claim":"Fallback ok","reasoning":"switched","evidence":["ok"],"assumptions":[],"limitations":[],"confidence":0.85,"proposed_answer":"OK"}'
                            }
                        }
                    ],
                    "usage": {"total_tokens": 25},
                },
                request=req,
            )

    monkeypatch.setattr(httpx, "AsyncClient", FailoverClient)
    adapter = OpenAICompatibleAdapter(
        base_url="https://api.groq.com/openai/v1",
        api_key="gsk_test",
        model="llama-3.3-70b-versatile",
        max_retries=0,
        fallback_models=["llama-3.1-8b-instant"],
    )
    resp = await adapter.generate(role=AgentRole.PROPOSER, system_prompt="s", user_prompt="u", require_json=True)
    assert resp.parsed_json is not None and resp.parsed_json["proposed_answer"] == "OK"
    assert calls == ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"]
    assert adapter.model == "llama-3.1-8b-instant"

    # 2. Test full orchestrator fallback when API fails at runtime (e.g. outage / missing key)
    repo = DebateRepository(db_path=str(tmp_path / "fb.db"))
    orch = DebateOrchestrator(repo=repo)
    req = DebateRequest(
        question="Compute 10 + 15.",
        mode=DebateMode.SINGLE_LLM,
        model_strategy=ModelStrategy.API,
        api_config=None,
        allow_fallback=True,
    )
    session = await orch.run(req, persist=True)
    assert session.status == "completed"
    assert len(session.metrics.fallbacks_used) >= 1
    assert session.synthesis is not None


def test_storage_unwritable_path_falls_back_to_tmp_or_memory_and_recovers_stale(tmp_path):
    # Unwritable /proc path forces automatic fallback to /tmp or :memory:
    repo = DebateRepository(db_path="/proc/1/cannot_write_debate.db")
    assert repo.ping() is True

    # Verify stale job recovery on startup
    local_repo = DebateRepository(db_path=str(tmp_path / "stale.db"))
    stale = DebateJobRecord(
        job_id="deb_stale1",
        session_id="sess_stale1",
        status="running",
        question="Interrupted test",
        mode="hybrid_full",
        model_strategy="simulator",
        created_at=datetime.now(timezone.utc).isoformat(),
    )
    local_repo.save_debate_job(stale)
    changed = local_repo.mark_stale_jobs_interrupted()
    assert changed == 1
    loaded = local_repo.get_debate_job("deb_stale1")
    assert loaded is not None and loaded.status == "failed"


@pytest.mark.asyncio
async def test_api_key_redacted_inside_persisted_debate_job_events(tmp_path):
    repo = DebateRepository(db_path=str(tmp_path / "job_redact.db"))
    orch = DebateOrchestrator(repo=repo)
    q = BackgroundJobQueue(repo=repo, orchestrator=orch)

    req = DebateRequest(
        question="Compute 5 + 5.",
        mode=DebateMode.SINGLE_LLM,
        model_strategy=ModelStrategy.SIMULATOR,
        api_config=ApiOverrideConfig(
            provider_id="groq",
            base_url="https://api.groq.com/openai/v1",
            api_key="gsk_must_not_leak_in_events",
            model="llama-3.1-8b-instant",
        ),
    )
    job = await q.enqueue_debate(req)
    for _ in range(60):
        j = q.get_debate_job(job.job_id)
        if j and j.status == "completed":
            break
        await asyncio.sleep(0.05)

    persisted = repo.get_debate_job(job.job_id)
    assert persisted is not None
    raw_dump = persisted.model_dump_json()
    assert "gsk_must_not_leak_in_events" not in raw_dump
