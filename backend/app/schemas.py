"""Core Pydantic schemas for DEBATE AI structured arguments, state, and telemetry."""

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, Field


class AgentRole(str, Enum):
    PROPOSER = "proposer"
    CRITIC = "critic"
    RESEARCHER = "researcher"
    ALTERNATIVE = "alternative"
    JUDGE = "judge"
    SYNTHESIZER = "synthesizer"


class ProblemType(str, Enum):
    MATHEMATICAL = "mathematical"
    CODING = "coding"
    TECHNICAL = "technical"
    SCIENTIFIC = "scientific"
    SUBJECTIVE = "subjective"
    GENERAL = "general"


class DebateMode(str, Enum):
    SINGLE_LLM = "single_llm"          # E1
    INDEPENDENT = "independent"        # E2
    FIXED_DEBATE = "fixed_debate"      # E3
    STRUCTURED_DEBATE = "structured"   # E4
    ADAPTIVE_FIXED = "adaptive_fixed"  # E5
    HYBRID_FULL = "hybrid_full"        # E6 (proposed full system)


class ModelStrategy(str, Enum):
    SIMULATOR = "simulator"
    SHARED_LOCAL = "shared_local"
    API = "api"
    HYBRID = "hybrid"


class RebuttalLink(BaseModel):
    target_argument_id: str
    target_agent: AgentRole
    objection_type: Literal["logical_gap", "missing_evidence", "edge_case", "alternative_tradeoff", "factual_error"]
    summary: str
    resolved: bool = False


class StructuredArgument(BaseModel):
    """Structured argument representation enforced across all debating agents."""

    id: str = Field(default_factory=lambda: str(uuid4())[:8])
    agent: AgentRole
    round_num: int = 0
    claim: str
    reasoning: str
    evidence: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    confidence: float = Field(ge=0.0, le=1.0, default=0.7)
    proposed_answer: str | None = None
    rebuttals: list[RebuttalLink] = Field(default_factory=list)
    model_used: str = "simulator"
    tokens_used: int = 0
    latency_ms: float = 0.0
    structured_valid: bool = True
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


class AgentSelectionDecision(BaseModel):
    problem_type: ProblemType
    complexity: Literal["low", "medium", "high"]
    selected_agents: list[AgentRole]
    skipped_agents: list[AgentRole]
    rationale: str
    policy_arm_id: str
    ucb_score: float = 0.0


class StoppingDecision(BaseModel):
    should_stop: bool
    reason: Literal[
        "continue",
        "arguments_converged",
        "no_new_evidence",
        "diminishing_returns",
        "token_budget_reached",
        "call_budget_reached",
        "max_rounds_reached",
        "single_pass_mode",
    ]
    convergence_score: float = Field(ge=0.0, le=1.0)
    novelty_ratio: float = Field(ge=0.0, le=1.0)
    quality_delta: float = 0.0
    tokens_spent: int = 0
    calls_spent: int = 0
    explanation: str = ""


class RoundRecord(BaseModel):
    round_num: int
    phase: Literal["independent", "debate", "final"]
    arguments: list[StructuredArgument] = Field(default_factory=list)
    stopping: StoppingDecision | None = None
    round_tokens: int = 0
    round_latency_ms: float = 0.0


class JudgeRubricScores(BaseModel):
    factual_correctness: float = Field(ge=0.0, le=1.0)
    logical_consistency: float = Field(ge=0.0, le=1.0)
    evidence_quality: float = Field(ge=0.0, le=1.0)
    counterargument_handling: float = Field(ge=0.0, le=1.0)
    uncertainty_calibration: float = Field(ge=0.0, le=1.0)
    claim_support_ratio: float = Field(ge=0.0, le=1.0)

    @property
    def overall_score(self) -> float:
        return round(
            (
                self.factual_correctness * 0.24
                + self.logical_consistency * 0.20
                + self.evidence_quality * 0.20
                + self.counterargument_handling * 0.14
                + self.uncertainty_calibration * 0.10
                + self.claim_support_ratio * 0.12
            ),
            4,
        )


class UnresolvedDisagreement(BaseModel):
    topic: str
    positions: list[str]
    agents_involved: list[AgentRole]
    why_unresolved: str


class JudgeEvaluation(BaseModel):
    winning_claim: str
    preferred_agent: AgentRole | None = None
    rubric: JudgeRubricScores
    overall_quality: float = Field(ge=0.0, le=1.0)
    agreement_rate: float = Field(ge=0.0, le=1.0)
    consensus_without_evidence_warning: bool = False
    unsupported_claims: list[str] = Field(default_factory=list)
    unresolved_disagreements: list[UnresolvedDisagreement] = Field(default_factory=list)
    verdict_rationale: str


class SynthesizedAnswer(BaseModel):
    conclusion: str
    extracted_answer: str | None = None
    supporting_arguments: list[str] = Field(default_factory=list)
    unresolved_disagreements: list[UnresolvedDisagreement] = Field(default_factory=list)
    confidence: float = Field(ge=0.0, le=1.0)
    caveats: list[str] = Field(default_factory=list)


class ApiOverrideConfig(BaseModel):
    """Per-request free LLM API configuration supplied from the frontend (never persisted with raw key)."""

    provider_id: str = "groq"
    base_url: str
    api_key: str = ""
    model: str


class DebateRequest(BaseModel):
    question: str = Field(..., min_length=3, max_length=4000)
    constraints: str = ""
    expected_output: str = ""
    mode: DebateMode = DebateMode.HYBRID_FULL
    model_strategy: ModelStrategy = ModelStrategy.SIMULATOR
    model_diversity_mode: Literal["same_model", "hybrid", "diverse_api"] = "same_model"
    max_rounds: int = Field(default=3, ge=1, le=6)
    token_budget: int = Field(default=4500, ge=300, le=50000)
    call_budget: int = Field(default=18, ge=1, le=60)
    ground_truth_hint: str | None = None
    api_config: ApiOverrideConfig | None = None
    allow_fallback: bool = True


class DebateMetrics(BaseModel):
    total_tokens: int = 0
    model_calls: int = 0
    total_latency_ms: float = 0.0
    rounds_executed: int = 0
    stop_reason: str = "completed"
    convergence_score: float = 0.0
    unsupported_claim_rate: float = 0.0
    reasoning_quality_score: float = 0.0
    fallbacks_used: list[str] = Field(default_factory=list)


class DebateSession(BaseModel):
    session_id: str = Field(default_factory=lambda: str(uuid4())[:12])
    request: DebateRequest
    selection: AgentSelectionDecision | None = None
    rounds: list[RoundRecord] = Field(default_factory=list)
    judge: JudgeEvaluation | None = None
    synthesis: SynthesizedAnswer | None = None
    metrics: DebateMetrics = Field(default_factory=DebateMetrics)
    status: Literal["pending", "running", "completed", "failed", "cancelled"] = "pending"
    error: str | None = None
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    completed_at: str | None = None


JobStatus = Literal["queued", "running", "completed", "failed", "cancelled"]


class DebateJobRecord(BaseModel):
    """Persistent queued/running/completed background debate job state."""

    job_id: str = Field(default_factory=lambda: f"deb_{str(uuid4())[:8]}")
    session_id: str = Field(default_factory=lambda: str(uuid4())[:12])
    status: JobStatus = "queued"
    queue_position: int = 0
    question: str
    mode: str
    model_strategy: str
    phase: str | None = None
    phase_label: str = ""
    thinking_agent: dict[str, Any] | None = None
    selection: AgentSelectionDecision | None = None
    verification_checks: list[str] = Field(default_factory=list)
    live_args: list[StructuredArgument] = Field(default_factory=list)
    live_tokens: int = 0
    live_calls: int = 0
    fallback_notices: list[str] = Field(default_factory=list)
    events: list[dict[str, Any]] = Field(default_factory=list)
    session: DebateSession | None = None
    error: str | None = None
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    started_at: str | None = None
    completed_at: str | None = None


class BenchmarkRunRequest(BaseModel):
    dataset: Literal["gsm8k", "math", "gpqa", "all"] = "all"
    experiments: list[Literal["E1", "E2", "E3", "E4", "E5", "E6"]] = Field(
        default_factory=lambda: ["E1", "E2", "E3", "E4", "E5", "E6"]
    )
    token_budget: int = Field(default=4000, ge=500, le=30000)
    max_items_per_dataset: int = Field(default=10, ge=1, le=200)
    model_strategy: ModelStrategy = ModelStrategy.SIMULATOR
    api_config: ApiOverrideConfig | None = None
    allow_fallback: bool = True


class BenchmarkJobRecord(BaseModel):
    """Persistent queued/running/completed background benchmark suite job."""

    job_id: str = Field(default_factory=lambda: f"job_{str(uuid4())[:8]}")
    status: JobStatus = "queued"
    queue_position: int = 0
    dataset: str = "all"
    model_strategy: str = "simulator"
    token_budget: int = 4000
    progress: float = 0.0
    stage: str = ""
    result: dict[str, Any] | None = None
    error: str | None = None
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    started_at: str | None = None
    completed_at: str | None = None


class ExperimentSummary(BaseModel):
    experiment_id: str
    system_name: str
    dataset: str
    items_evaluated: int
    accuracy: float
    reasoning_quality: float
    unsupported_claim_rate: float
    avg_tokens: float
    avg_calls: float
    avg_latency_ms: float
    avg_rounds: float
    token_budget: int
    details: dict[str, Any] = Field(default_factory=dict)
