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
