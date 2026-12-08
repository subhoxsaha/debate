"""Unit tests for intelligent stopping and evidence-based judging."""

from backend.app.engine.judge import EvidenceBasedJudge
from backend.app.engine.stopping import IntelligentStoppingEvaluator
from backend.app.schemas import (
    AgentRole,
    DebateMode,
    RebuttalLink,
    RoundRecord,
    StructuredArgument,
)


def test_stopping_convergence_and_budget():
    stopper = IntelligentStoppingEvaluator(convergence_threshold=0.80, min_novelty_ratio=0.15)
    a0 = StructuredArgument(
        agent=AgentRole.PROPOSER,
        round_num=0,
        claim="Use Hybrid CNN-ViT",
        reasoning="Balances speed and small object recall",
        evidence=["P2 FPN improves small object AP"],
        proposed_answer="Hybrid CNN-ViT",
        confidence=0.82,
    )
    b0 = StructuredArgument(
        agent=AgentRole.CRITIC,
        round_num=0,
        claim="Use Hybrid CNN-ViT with constraints",
        reasoning="Pure ViT exceeds 4 GB VRAM",
        evidence=["4 GB VRAM limit"],
        proposed_answer="Hybrid CNN-ViT",
        confidence=0.84,
    )
    a1 = a0.model_copy(update={"round_num": 1})
    b1 = b0.model_copy(update={"round_num": 1})

    r0 = RoundRecord(round_num=0, phase="independent", arguments=[a0, b0])
    r1 = RoundRecord(round_num=1, phase="debate", arguments=[a1, b1])

    dec = stopper.evaluate(
        mode=DebateMode.HYBRID_FULL,
        rounds=[r0, r1],
        max_rounds=3,
        tokens_spent=700,
        token_budget=4000,
        calls_spent=4,
        call_budget=18,
    )
    assert dec.should_stop is True
    assert dec.reason in ("arguments_converged", "no_new_evidence")

    budget_stop = stopper.evaluate(
        mode=DebateMode.STRUCTURED_DEBATE,
        rounds=[r0, r1],
        max_rounds=3,
        tokens_spent=4100,
        token_budget=4000,
        calls_spent=4,
        call_budget=18,
    )
    assert budget_stop.should_stop is True
    assert budget_stop.reason == "token_budget_reached"


def test_judge_flags_consensus_without_evidence_and_preserves_disagreements():
    judge = EvidenceBasedJudge()

    # Case 1: High agreement, zero evidence -> warning must fire
    unbacked_1 = StructuredArgument(
        agent=AgentRole.PROPOSER,
        claim="Answer is 42",
        reasoning="Guess",
        evidence=[],
        confidence=0.95,
        proposed_answer="42",
    )
    unbacked_2 = StructuredArgument(
        agent=AgentRole.CRITIC,
        claim="Answer is 42",
        reasoning="Agree",
        evidence=[],
        confidence=0.92,
        proposed_answer="42",
    )
    eval_unbacked = judge.evaluate([RoundRecord(round_num=0, phase="independent", arguments=[unbacked_1, unbacked_2])])
    assert eval_unbacked.consensus_without_evidence_warning is True
    assert len(eval_unbacked.unsupported_claims) == 2

    # Case 2: Unresolved disagreement & open rebuttal preserved into synthesis
    p = StructuredArgument(
        agent=AgentRole.PROPOSER,
        claim="Use Hybrid CNN-ViT",
        reasoning="Global context helps occlusion",
        evidence=["Occlusion benchmark gain"],
        limitations=["Higher TensorRT tuning effort"],
        confidence=0.85,
        proposed_answer="Hybrid CNN-ViT",
    )
    alt = StructuredArgument(
        agent=AgentRole.ALTERNATIVE,
        claim="Use Pure CNN + P2",
        reasoning="Lower latency on RTX 2050",
        evidence=["45+ FPS in FP16 TensorRT"],
        limitations=["Lower occluded recall"],
        confidence=0.80,
        proposed_answer="Pure CNN + P2",
        rebuttals=[
            RebuttalLink(
                target_argument_id=p.id,
                target_agent=AgentRole.PROPOSER,
                objection_type="alternative_tradeoff",
                summary="Latency budget may forbid attention blocks",
                resolved=False,
            )
        ],
    )
    eval_dis = judge.evaluate([RoundRecord(round_num=1, phase="debate", arguments=[p, alt])])
    assert eval_dis.consensus_without_evidence_warning is False
    assert len(eval_dis.unresolved_disagreements) >= 2
    synth = judge.synthesize([RoundRecord(round_num=1, phase="debate", arguments=[p, alt])], eval_dis)
    assert len(synth.unresolved_disagreements) >= 2
