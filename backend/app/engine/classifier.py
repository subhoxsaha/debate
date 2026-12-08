"""Adaptive problem classifier and UCB1-informed agent selector."""

from __future__ import annotations

import math
import re
from datetime import datetime, timezone

from backend.app.schemas import (
    AgentRole,
    AgentSelectionDecision,
    DebateMode,
    ProblemType,
)
from backend.app.storage import DebateRepository


class ProblemClassifier:
    """Lightweight deterministic classifier for problem type and complexity."""

    _MATH_PATTERNS = (
        r"\b(calculate|solve|equation|integral|derivative|probability|sum|percent|ratio|algebra|geometry|how many|how much)\b",
        r"[0-9]+\s*[+\-*/=^]\s*[0-9]+",
        r"\$?\\frac|\bmath\b|\bgsm8k\b",
    )
    _CODE_PATTERNS = (
        r"\b(python|javascript|typescript|react|fastapi|sql|algorithm|function|bug|refactor|regex|api|docker|kubernetes|code)\b",
    )
    _SCI_PATTERNS = (
        r"\b(quantum|protein|molecule\w*|thermodynamic\w*|entropy|gibbs|enthalpy|biology|chemistry|physics|genetics|neuroscience|enzyme|crispr|wavelength|gpqa)\b",
    )
    _TECH_PATTERNS = (
        r"\b(cnn|vit|vision transformer|rtx|vram|gpu|architecture|latency|throughput|database|system design|model|neural|quantiz)\b",
    )
    _SUBJ_PATTERNS = (
        r"\b(should we|ethical|policy|better|preferable|tradeoff|trade-off|strategy|opinion|recommend)\b",
    )

    def classify(self, question: str) -> tuple[ProblemType, str]:
        q = question.lower()
        scores = {
            ProblemType.MATHEMATICAL: sum(bool(re.search(p, q)) for p in self._MATH_PATTERNS),
            ProblemType.CODING: sum(bool(re.search(p, q)) for p in self._CODE_PATTERNS),
            ProblemType.SCIENTIFIC: sum(bool(re.search(p, q)) for p in self._SCI_PATTERNS),
            ProblemType.TECHNICAL: sum(bool(re.search(p, q)) for p in self._TECH_PATTERNS),
            ProblemType.SUBJECTIVE: sum(bool(re.search(p, q)) for p in self._SUBJ_PATTERNS),
        }

        # Technical architecture questions often contain "should we"; prefer technical if hardware/arch keywords exist.
        best_type = max(scores, key=lambda k: scores[k])
        if scores[best_type] == 0:
            best_type = ProblemType.GENERAL

        word_count = len(question.split())
        has_constraints = any(w in q for w in ("constraint", "budget", "vram", "prove", "compare", "multi-step"))
        if word_count > 45 or has_constraints or scores.get(best_type, 0) >= 2:
            complexity = "high" if word_count > 65 or (has_constraints and word_count > 20) else "medium"
        else:
            complexity = "low"

        return best_type, complexity


class AdaptiveAgentSelector:
    """Selects optimal agent subsets per problem type and updates utility weights via UCB1."""

    # Candidate arms per problem type: (arm_suffix, active_debating_agents)
    _CANDIDATE_ARMS: dict[ProblemType, list[tuple[str, list[AgentRole]]]] = {
        ProblemType.MATHEMATICAL: [
            ("math_lean", [AgentRole.PROPOSER, AgentRole.CRITIC]),
            ("math_verified", [AgentRole.PROPOSER, AgentRole.CRITIC, AgentRole.RESEARCHER]),
        ],
        ProblemType.CODING: [
            ("code_lean", [AgentRole.PROPOSER, AgentRole.CRITIC]),
            ("code_full", [AgentRole.PROPOSER, AgentRole.CRITIC, AgentRole.RESEARCHER]),
        ],
        ProblemType.TECHNICAL: [
            ("tech_core", [AgentRole.PROPOSER, AgentRole.CRITIC, AgentRole.RESEARCHER]),
            ("tech_full", [AgentRole.PROPOSER, AgentRole.CRITIC, AgentRole.RESEARCHER, AgentRole.ALTERNATIVE]),
        ],
        ProblemType.SCIENTIFIC: [
            ("sci_verified", [AgentRole.PROPOSER, AgentRole.RESEARCHER, AgentRole.CRITIC]),
            ("sci_full", [AgentRole.PROPOSER, AgentRole.RESEARCHER, AgentRole.CRITIC, AgentRole.ALTERNATIVE]),
        ],
        ProblemType.SUBJECTIVE: [
            ("subj_tradeoff", [AgentRole.PROPOSER, AgentRole.ALTERNATIVE, AgentRole.CRITIC]),
            ("subj_full", [AgentRole.PROPOSER, AgentRole.ALTERNATIVE, AgentRole.CRITIC, AgentRole.RESEARCHER]),
        ],
        ProblemType.GENERAL: [
            ("gen_lean", [AgentRole.PROPOSER, AgentRole.CRITIC]),
            ("gen_full", [AgentRole.PROPOSER, AgentRole.CRITIC, AgentRole.RESEARCHER, AgentRole.ALTERNATIVE]),
        ],
    }

    ALL_DEBATING_AGENTS = [
        AgentRole.PROPOSER,
        AgentRole.CRITIC,
        AgentRole.RESEARCHER,
        AgentRole.ALTERNATIVE,
    ]

    def __init__(self, repo: DebateRepository | None = None) -> None:
        self.classifier = ProblemClassifier()
        self.repo = repo

    def select(self, question: str, mode: DebateMode, token_budget: int) -> AgentSelectionDecision:
        problem_type, complexity = self.classifier.classify(question)

        if mode == DebateMode.SINGLE_LLM:
            selected = [AgentRole.PROPOSER]
            skipped = [r for r in AgentRole if r not in selected]
            return AgentSelectionDecision(
                problem_type=problem_type,
                complexity=complexity,
                selected_agents=selected,
                skipped_agents=skipped,
                rationale="E1 Single-LLM baseline uses only Proposer.",
                policy_arm_id="e1_single",
                ucb_score=0.0,
            )

        if mode == DebateMode.INDEPENDENT:
            selected = [AgentRole.PROPOSER, AgentRole.RESEARCHER, AgentRole.ALTERNATIVE, AgentRole.SYNTHESIZER]
            skipped = [r for r in AgentRole if r not in selected]
            return AgentSelectionDecision(
                problem_type=problem_type,
                complexity=complexity,
                selected_agents=selected,
                skipped_agents=skipped,
                rationale="E2 Independent baseline runs 3 non-debating agents + Synthesizer.",
                policy_arm_id="e2_independent",
                ucb_score=0.0,
            )

        if mode in (DebateMode.FIXED_DEBATE, DebateMode.STRUCTURED_DEBATE):
            selected = [*self.ALL_DEBATING_AGENTS, AgentRole.JUDGE, AgentRole.SYNTHESIZER]
            return AgentSelectionDecision(
                problem_type=problem_type,
                complexity=complexity,
                selected_agents=selected,
                skipped_agents=[],
                rationale=f"{mode.value} activates all 6 agents without adaptive pruning.",
                policy_arm_id=f"{mode.value}_all",
                ucb_score=0.0,
            )

        # E5 & E6: Adaptive agent selection
        candidates = self._CANDIDATE_ARMS[problem_type]
        arm_suffix, debaters = candidates[0] if (complexity == "low" or token_budget < 2200) else candidates[-1]
        ucb_score = 0.0

        # If we have repository policy stats and budget allows exploration, compute UCB1 score
        if self.repo is not None and token_budget >= 2200:
            total_pulls = 1
            stats: list[tuple[str, list[AgentRole], int, float]] = []
            for suffix, agents in candidates:
                pulls, total_reward = self.repo.get_policy_arm(f"{problem_type.value}:{suffix}")
                total_pulls += pulls
                stats.append((suffix, agents, pulls, total_reward))

            # Pick best UCB1 arm (biasing slightly toward leaner arm when budget is modest)
            best_val = -1.0
            for idx, (suffix, agents, pulls, total_reward) in enumerate(stats):
                if pulls == 0:
                    # Deterministic tie-break: lean for low/medium tight budget, full for high complexity
                    prior = 0.85 if (idx == 0 and complexity != "high") or (idx == 1 and complexity == "high") else 0.72
                    score = prior
                else:
                    mean_reward = total_reward / pulls
                    explore = 0.35 * math.sqrt(math.log(total_pulls) / pulls)
                    score = mean_reward + explore
                if score > best_val:
                    best_val = score
                    arm_suffix = suffix
                    debaters = agents
                    ucb_score = round(score, 4)

        selected = [*debaters, AgentRole.JUDGE, AgentRole.SYNTHESIZER]
        skipped = [r for r in AgentRole if r not in selected]
        rationale = (
            f"Classified as {problem_type.value} ({complexity} complexity); "
            f"adaptive policy '{arm_suffix}' activated {len(debaters)} debaters + Judge/Synthesizer "
            f"and skipped {[s.value for s in skipped] or ['none']}."
        )
        return AgentSelectionDecision(
            problem_type=problem_type,
            complexity=complexity,
            selected_agents=selected,
            skipped_agents=skipped,
            rationale=rationale,
            policy_arm_id=f"{problem_type.value}:{arm_suffix}",
            ucb_score=ucb_score,
        )

    def record_outcome(
        self,
        decision: AgentSelectionDecision,
        quality_score: float,
        tokens_spent: int,
        token_budget: int,
    ) -> None:
        """Update bandit arm reward balancing quality and compute efficiency."""
        if self.repo is None or ":" not in decision.policy_arm_id:
            return
        efficiency = max(0.0, 1.0 - (tokens_spent / max(token_budget, 1)) * 0.35)
        reward = round(0.72 * quality_score + 0.28 * efficiency, 4)
        self.repo.update_policy_arm(
            arm_id=decision.policy_arm_id,
            problem_type=decision.problem_type.value,
            reward=reward,
            updated_at=datetime.now(timezone.utc).isoformat(),
        )
