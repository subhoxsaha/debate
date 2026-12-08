"""Unit tests for schemas, problem classification, and adaptive agent selection."""

from pathlib import Path

from backend.app.engine.classifier import AdaptiveAgentSelector, ProblemClassifier
from backend.app.schemas import AgentRole, DebateMode, ProblemType, StructuredArgument
from backend.app.storage import DebateRepository


def test_structured_argument_defaults():
    arg = StructuredArgument(
        agent=AgentRole.PROPOSER,
        claim="Hybrid CNN is preferable",
        reasoning="Local spatial bias + bounded attention",
        evidence=["Fits 4 GB VRAM"],
        assumptions=["FP16 inference"],
        limitations=["Requires TensorRT tuning"],
        confidence=0.82,
    )
    assert arg.confidence == 0.82
    assert arg.structured_valid is True
    assert len(arg.id) == 8


def test_problem_classifier_domains():
    clf = ProblemClassifier()
    t1, _ = clf.classify("Should we use a CNN, Vision Transformer or hybrid architecture on an RTX 2050?")
    assert t1 == ProblemType.TECHNICAL

    t2, _ = clf.classify("Calculate the total distance if a train travels 60 mph for 2 hours and 40 mph for 1 hour.")
    assert t2 == ProblemType.MATHEMATICAL

    t3, _ = clf.classify("Fix this Python FastAPI async SQL bug in our algorithm.")
    assert t3 == ProblemType.CODING

    t4, _ = clf.classify("Which thermodynamic quantity decreases in a spontaneous process at constant pressure?")
    assert t4 == ProblemType.SCIENTIFIC


def test_adaptive_selector_and_ucb_updates(tmp_path: Path):
    repo = DebateRepository(db_path=str(tmp_path / "test.db"))
    selector = AdaptiveAgentSelector(repo=repo)

    e1 = selector.select("Solve 2x + 4 = 10", DebateMode.SINGLE_LLM, 3000)
    assert e1.selected_agents == [AgentRole.PROPOSER]

    e6_math = selector.select("Solve 2x + 4 = 10", DebateMode.HYBRID_FULL, 3000)
    assert AgentRole.CRITIC in e6_math.selected_agents
    assert AgentRole.ALTERNATIVE in e6_math.skipped_agents

    selector.record_outcome(e6_math, quality_score=0.92, tokens_spent=650, token_budget=3000)
    arms = repo.list_policy_arms()
    assert len(arms) == 1
    assert arms[0]["pulls"] == 1
    assert arms[0]["avg_reward"] > 0.7
