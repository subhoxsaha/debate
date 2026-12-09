"""Tests for real SymPy verifier, LLM Judge/Synthesizer parsing, API adapter retries, and runtime status."""

from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.engine.judge import EvidenceBasedJudge
from backend.app.engine.verifier import (
    are_answers_equivalent,
    extract_answer_from_prose,
    verify_question_math,
)
from backend.app.main import app
from backend.app.models.api_adapter import OpenAICompatibleAdapter
from backend.app.schemas import AgentRole, RoundRecord, StructuredArgument


def test_sympy_verifier_and_prose_extractor():
    checks = verify_question_math("Solve for x if 3x - 7 = 2x + 11.")
    assert any("18" in c for c in checks)

    arith = verify_question_math("Compute 24 * 5 - 10.")
    assert any("110" in c for c in arith)

    assert are_answers_equivalent("0.5", "1/2") is True
    assert are_answers_equivalent("$74.80", "74.8") is True
    assert are_answers_equivalent("Option B", "B") is True

    ans, conf = extract_answer_from_prose("After careful checking, therefore the final answer is: 42\nConfidence: 88%")
    assert ans == "42"
    assert conf == 0.88


def test_judge_merges_real_llm_rubric_and_synth_caveats():
    judge = EvidenceBasedJudge()
    p = StructuredArgument(
        agent=AgentRole.PROPOSER,
        claim="Use Hybrid CNN-ViT",
        reasoning="Local features + bounded attention",
        evidence=["P2 FPN improves small object AP"],
        limitations=["Requires TensorRT calibration"],
        confidence=0.84,
        proposed_answer="Hybrid",
    )
    llm_judge_arg = StructuredArgument(
        agent=AgentRole.JUDGE,
        claim="Hybrid CNN-ViT is best justified",
        reasoning="Strong evidence for P2 FPN under 4 GB VRAM.",
        evidence=["4 GB VRAM benchmark constraint"],
        confidence=0.88,
        proposed_answer="Hybrid",
        metadata={
            "preferred_agent": "proposer",
            "rubric": {
                "factual_correctness": 0.90,
                "logical_consistency": 0.88,
                "evidence_quality": 0.85,
                "counterargument_handling": 0.82,
                "uncertainty_calibration": 0.80,
                "claim_support_ratio": 0.92,
            },
            "unresolved_disagreements": [
                {
                    "topic": "Dataset size threshold",
                    "positions": ["Proposer: hybrid wins", "Alternative: pure CNN wins under 5k images"],
                    "agents_involved": ["proposer", "alternative"],
                    "why_unresolved": "Dataset size was unspecified.",
                }
            ],
        },
    )
    ev = judge.evaluate([RoundRecord(round_num=1, phase="debate", arguments=[p])], judge_argument=llm_judge_arg)
    assert ev.preferred_agent == AgentRole.PROPOSER
    assert ev.rubric.factual_correctness > 0.85
    assert any(d.topic == "Dataset size threshold" for d in ev.unresolved_disagreements)

    llm_synth = StructuredArgument(
        agent=AgentRole.SYNTHESIZER,
        claim="Deploy Hybrid CNN-ViT with a pure CNN baseline check.",
        reasoning="Synthesized evidence and unresolved dataset-size trade-off.",
        evidence=["P2 FPN boosts small-object recall"],
        confidence=0.87,
        proposed_answer="Hybrid",
        metadata={"caveats": ["Benchmark INT8 vs FP16 latency on target camera stream."]},
    )
    synth = judge.synthesize([RoundRecord(round_num=1, phase="debate", arguments=[p])], ev, synth_argument=llm_synth)
    assert synth.extracted_answer == "Hybrid"
    assert "Benchmark INT8 vs FP16 latency on target camera stream." in synth.caveats


@pytest.mark.asyncio
async def test_openai_adapter_retry_and_json_repair(monkeypatch: pytest.MonkeyPatch):
    calls = {"count": 0}

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, headers=None, json=None):
            calls["count"] += 1
            req = httpx.Request("POST", url)
            # 1st attempt: rate limit 429; 2nd attempt: invalid JSON; 3rd attempt (repair): valid JSON
            if calls["count"] == 1:
                return httpx.Response(429, json={"error": "rate limit"}, request=req)
            if calls["count"] == 2:
                return httpx.Response(
                    200,
                    json={"choices": [{"message": {"content": "Claim: 18 (not valid json)"}}], "usage": {"total_tokens": 30}},
                    request=req,
                )
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": '{"claim":"x=18","reasoning":"solved","evidence":["3*18-7=47"],"assumptions":[],"limitations":[],"confidence":0.9,"proposed_answer":"18"}'
                            }
                        }
                    ],
                    "usage": {"total_tokens": 45},
                },
                request=req,
            )

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)
    adapter = OpenAICompatibleAdapter(base_url="https://api.example.com/v1", api_key="test-key", model="gpt-4o-mini", max_retries=2)
    resp = await adapter.generate(role=AgentRole.PROPOSER, system_prompt="sys", user_prompt="user", require_json=True)
    assert resp.structured_valid is True
    assert resp.parsed_json["proposed_answer"] == "18"
    assert resp.tokens_used == 75
    assert calls["count"] == 3


def test_models_status_endpoint():
    client = TestClient(app)
    resp = client.get("/api/models/status")
    assert resp.status_code == 200
    data = resp.json()
    assert "gpu" in data
    assert "packages" in data
    assert data["packages"]["sympy"] is True
    assert data["strategies_ready"]["simulator"] is True


def test_parse_quirky_llm_confidence_and_types():
    from backend.app.engine.graph import _as_str_list, _parse_confidence

    assert _parse_confidence("0.82") == 0.82
    assert _parse_confidence("85%") == 0.85
    assert _parse_confidence(90) == 0.9
    assert _parse_confidence("high", default=0.72) == 0.72
    assert _as_str_list("single evidence string") == ["single evidence string"]
    assert _as_str_list(None) == []


def test_free_llm_presets_enforcement_and_key_redaction(tmp_path):
    from backend.app.schemas import ApiOverrideConfig, DebateMode, DebateRequest, DebateSession, ModelStrategy
    from backend.app.storage import DebateRepository

    client = TestClient(app)
    status_resp = client.get("/api/models/status")
    assert status_resp.status_code == 200
    presets = status_resp.json()["free_llm_presets"]
    assert any(p["id"] == "groq" for p in presets)
    assert any(p["id"] == "gemini" for p in presets)

    # Custom/unlisted URLs or paid models must be rejected
    bad_resp = client.post(
        "/api/models/test",
        json={
            "provider_id": "custom",
            "base_url": "https://evil.example.com/v1",
            "api_key": "secret",
            "model": "gpt-4-expensive",
        },
    )
    assert bad_resp.status_code == 400
    assert "pre-defined free LLM" in bad_resp.json()["detail"]

    # Raw API keys must be redacted before persisting to SQLite/Postgres
    repo = DebateRepository(db_path=str(tmp_path / "redact.db"))
    sess = DebateSession(
        request=DebateRequest(
            question="Test redaction",
            mode=DebateMode.SINGLE_LLM,
            model_strategy=ModelStrategy.API,
            api_config=ApiOverrideConfig(
                provider_id="groq",
                base_url="https://api.groq.com/openai/v1",
                api_key="gsk_super_secret_key",
                model="llama-3.1-8b-instant",
            ),
        )
    )
    repo.save_session(sess)
    loaded = repo.get_session(sess.session_id)
    assert loaded is not None
    assert loaded.request.api_config.api_key == "***"


def test_url_and_dsn_sanitization_prevents_idna_errors():
    from backend.app.models.api_adapter import _sanitize_base_url
    from backend.app.storage import _clean_dsn

    assert _sanitize_base_url(' "https://api.groq.com/openai/v1/" ') == "https://api.groq.com/openai/v1"
    with pytest.raises(ValueError):
        _sanitize_base_url("https:///v1")
    with pytest.raises(ValueError):
        _sanitize_base_url("https://bad..host.com/v1")

    assert _clean_dsn(' "postgres://user:pass@ep-1.neon.tech/db" ') == "postgresql://user:pass@ep-1.neon.tech/db"
    assert (
        _clean_dsn("psql 'postgresql://user:pass@ep-1.neon.tech/db?sslmode=require'")
        == "postgresql://user:pass@ep-1.neon.tech/db?sslmode=require"
    )
    assert _clean_dsn("   ") is None
    with pytest.raises(ValueError):
        _clean_dsn("postgresql://user:pass@ep-...neon.tech/db")


def test_repository_falls_back_gracefully_on_bad_postgres_dsn(tmp_path):
    from backend.app.storage import DebateRepository

    repo = DebateRepository(
        db_path=str(tmp_path / "fallback.db"),
        postgres_dsn="postgresql://user:pass@ep-...neon.tech/db",
    )
    assert repo.backend == "sqlite"
    assert repo.postgres_error is not None
    assert repo.ping() is True


@pytest.mark.asyncio
async def test_api_adapter_strips_bearer_and_explains_401(monkeypatch: pytest.MonkeyPatch):
    adapter = OpenAICompatibleAdapter(
        base_url="https://api.groq.com/openai/v1",
        api_key="Bearer gsk_test_123",
        model="llama-3.1-8b-instant",
    )
    assert adapter.api_key == "gsk_test_123"

    class Fake401Client:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, headers=None, json=None):
            req = httpx.Request("POST", url)
            return httpx.Response(401, json={"error": {"message": "Invalid API Key"}}, request=req)

    monkeypatch.setattr(httpx, "AsyncClient", Fake401Client)
    with pytest.raises(RuntimeError, match="401 Unauthorized.*Invalid API Key"):
        await adapter.generate(role=AgentRole.PROPOSER, system_prompt="s", user_prompt="u", require_json=False)


def test_registry_requires_frontend_api_config_never_env(monkeypatch: pytest.MonkeyPatch):
    from backend.app.models.registry import ModelRegistry
    from backend.app.schemas import ApiOverrideConfig, DebateMode, DebateRequest, ModelStrategy

    monkeypatch.setenv("DEBATE_API_KEY", "gsk_should_never_be_used")
    reg = ModelRegistry()

    with pytest.raises(ValueError, match="No frontend API configuration"):
        reg.resolve(
            DebateRequest(
                question="Test question",
                mode=DebateMode.SINGLE_LLM,
                model_strategy=ModelStrategy.API,
                api_config=None,
            )
        )

    adapters = reg.resolve(
        DebateRequest(
            question="Test question",
            mode=DebateMode.SINGLE_LLM,
            model_strategy=ModelStrategy.API,
            api_config=ApiOverrideConfig(
                provider_id="groq",
                base_url="https://api.groq.com/openai/v1",
                api_key="gsk_frontend_only",
                model="llama-3.1-8b-instant",
            ),
        )
    )
    assert adapters[AgentRole.PROPOSER][0].api_key == "gsk_frontend_only"


@pytest.mark.asyncio
async def test_gemini_404_discovers_live_model_and_uses_native_fallback(monkeypatch: pytest.MonkeyPatch):
    class FakeGeminiClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, params=None):
            req = httpx.Request("GET", url)
            return httpx.Response(
                200,
                json={
                    "models": [
                        {
                            "name": "models/gemini-flash-latest",
                            "supportedGenerationMethods": ["generateContent"],
                        }
                    ]
                },
                request=req,
            )

        async def post(self, url, headers=None, params=None, json=None):
            req = httpx.Request("POST", url)
            if url.endswith("/chat/completions"):
                return httpx.Response(404, json={"error": {"message": "Model not found"}}, request=req)
            if ":generateContent" in url:
                return httpx.Response(
                    200,
                    json={
                        "candidates": [{"content": {"parts": [{"text": "OK"}]}}],
                        "usageMetadata": {"totalTokenCount": 12},
                    },
                    request=req,
                )
            return httpx.Response(404, request=req)

    monkeypatch.setattr(httpx, "AsyncClient", FakeGeminiClient)
    adapter = OpenAICompatibleAdapter(
        base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        api_key="AIza_fake_key",
        model="gemini-2.0-flash",
    )
    resp = await adapter.generate(role=AgentRole.PROPOSER, system_prompt="s", user_prompt="u", require_json=False)
    assert resp.raw_text == "OK"
    assert adapter.model == "gemini-flash-latest"
    assert resp.tokens_used == 12
