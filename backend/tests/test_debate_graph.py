"""End-to-end LangGraph debate orchestration tests across E1-E6 modes."""

from pathlib import Path

import pytest

from backend.app.engine.graph import DebateOrchestrator
from backend.app.schemas import DebateMode, DebateRequest
from backend.app.storage import DebateRepository


@pytest.mark.asyncio
async def test_rtx2050_debate_full_proposed_pipeline(tmp_path: Path):
    repo = DebateRepository(db_path=str(tmp_path / "graph.db"))
    orch = DebateOrchestrator(repo=repo)

    req = DebateRequest(
        question="Should we use a CNN, Vision Transformer or hybrid architecture for detecting small objects on an RTX 2050?",
        constraints="4 GB VRAM, >= 30 FPS",
        mode=DebateMode.HYBRID_FULL,
        max_rounds=3,
        token_budget=5000,
    )
    sess = await orch.run(req)

    assert sess.status == "completed"
    assert sess.selection is not None
    assert sess.judge is not None
    assert sess.synthesis is not None
    assert "hybrid" in sess.synthesis.conclusion.lower()
    assert sess.metrics.total_tokens > 0
    assert sess.metrics.rounds_executed >= 2


@pytest.mark.asyncio
async def test_e6_efficiency_vs_e3_fixed_debate(tmp_path: Path):
    repo = DebateRepository(db_path=str(tmp_path / "eff.db"))
    orch = DebateOrchestrator(repo=repo)

    question = "Solve for x if 3x - 7 = 2x + 11."
    e3_sess = await orch.run(
        DebateRequest(
            question=question,
            mode=DebateMode.FIXED_DEBATE,
            max_rounds=3,
            token_budget=8000,
            ground_truth_hint="18",
        )
    )
    e6_sess = await orch.run(
        DebateRequest(
            question=question,
            mode=DebateMode.HYBRID_FULL,
            max_rounds=3,
            token_budget=8000,
            ground_truth_hint="18",
        )
    )

    assert e3_sess.status == "completed"
    assert e6_sess.status == "completed"
    assert e6_sess.synthesis.extracted_answer == "18"
    assert e6_sess.metrics.total_tokens < e3_sess.metrics.total_tokens
    assert e6_sess.metrics.model_calls < e3_sess.metrics.model_calls
