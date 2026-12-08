"""Intelligent stopping evaluator with semantic n-gram cosine similarity and symbolic equivalence."""

from __future__ import annotations

import math
import re
from collections import Counter

from backend.app.engine.verifier import are_answers_equivalent
from backend.app.schemas import DebateMode, RoundRecord, StoppingDecision, StructuredArgument


def _ngrams(text: str) -> Counter[str]:
    cleaned = re.sub(r"\s+", " ", text.lower()).strip()
    words = re.findall(r"[a-z0-9]+", cleaned)
    counts: Counter[str] = Counter(w for w in words if len(w) > 2)
    for i in range(max(0, len(cleaned) - 2)):
        gram = cleaned[i : i + 3]
        if gram.strip():
            counts[f"c:{gram}"] += 1
    return counts


def _cosine_similarity(a: str, b: str) -> float:
    va, vb = _ngrams(a), _ngrams(b)
    if not va and not vb:
        return 1.0
    if not va or not vb:
        return 0.0
    dot = sum(va[k] * vb[k] for k in (va.keys() & vb.keys()))
    na = math.sqrt(sum(v * v for v in va.values()))
    nb = math.sqrt(sum(v * v for v in vb.values()))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


def compute_convergence(current_args: list[StructuredArgument], prev_args: list[StructuredArgument]) -> float:
    """Measure agreement across active agents (symbolic answer equivalence + cosine claim similarity)."""
    if not current_args:
        return 0.0

    # 1. Proposed answer agreement using symbolic/numeric equivalence
    answers = [a.proposed_answer.strip() for a in current_args if a.proposed_answer]
    if len(answers) >= 2:
        clusters: list[int] = []
        for i, ans in enumerate(answers):
            matches = sum(1 for j, other in enumerate(answers) if i == j or are_answers_equivalent(ans, other))
            clusters.append(matches)
        ans_agreement = max(clusters) / len(answers)
    else:
        ans_agreement = 0.5

    # 2. Cross-round claim stability (same agent's claim stabilized vs prior round)
    stability_scores: list[float] = []
    prev_by_agent = {a.agent: a for a in prev_args}
    for arg in current_args:
        if arg.agent in prev_by_agent:
            stability_scores.append(_cosine_similarity(arg.claim, prev_by_agent[arg.agent].claim))

    claim_stability = sum(stability_scores) / len(stability_scores) if stability_scores else 0.45

    # 3. Pairwise claim similarity within current round
    pair_sims: list[float] = []
    for i in range(len(current_args)):
        for j in range(i + 1, len(current_args)):
            pair_sims.append(_cosine_similarity(current_args[i].claim, current_args[j].claim))
    intra_sim = sum(pair_sims) / len(pair_sims) if pair_sims else 0.5

    if len(answers) >= 2:
        score = 0.55 * ans_agreement + 0.30 * claim_stability + 0.15 * intra_sim
    else:
        score = 0.55 * claim_stability + 0.45 * intra_sim
    return round(min(1.0, max(0.0, score)), 4)


def compute_novelty_ratio(current_args: list[StructuredArgument], all_prior_args: list[StructuredArgument]) -> float:
    """Measure fraction of non-redundant evidence/rebuttal items introduced in the current round."""
    prior_items: list[str] = []
    for arg in all_prior_args:
        prior_items.extend(ev.strip() for ev in arg.evidence if ev.strip())
        prior_items.extend(reb.summary.strip() for reb in arg.rebuttals if reb.summary.strip())

    current_items: list[str] = []
    for arg in current_args:
        current_items.extend(ev.strip() for ev in arg.evidence if ev.strip())
        current_items.extend(reb.summary.strip() for reb in arg.rebuttals if reb.summary.strip())

    if not current_items:
        return 0.0

    novel = 0
    for item in current_items:
        is_duplicate = any(_cosine_similarity(item, prev) >= 0.85 for prev in prior_items)
        if not is_duplicate:
            novel += 1
    return round(novel / len(current_items), 4)


def estimate_round_quality(args: list[StructuredArgument]) -> float:
    """Proxy quality score of a round based on evidence backing, confidence, and unresolved rebuttals."""
    if not args:
        return 0.0
    ev_backed = sum(1 for a in args if len(a.evidence) > 0) / len(args)
    avg_conf = sum(a.confidence for a in args) / len(args)
    unresolved = sum(1 for a in args for r in a.rebuttals if not r.resolved)
    penalty = min(0.25, unresolved * 0.06)
    return round(max(0.0, min(1.0, 0.50 * ev_backed + 0.50 * avg_conf - penalty)), 4)


class IntelligentStoppingEvaluator:
    """Evaluates whether multi-agent debate should stop or continue to another round."""

    def __init__(
        self,
        convergence_threshold: float = 0.82,
        min_novelty_ratio: float = 0.16,
        min_quality_delta: float = 0.03,
    ) -> None:
        self.convergence_threshold = convergence_threshold
        self.min_novelty_ratio = min_novelty_ratio
        self.min_quality_delta = min_quality_delta

    def evaluate(
        self,
        *,
        mode: DebateMode,
        rounds: list[RoundRecord],
        max_rounds: int,
        tokens_spent: int,
        token_budget: int,
        calls_spent: int,
        call_budget: int,
    ) -> StoppingDecision:
        if mode in (DebateMode.SINGLE_LLM, DebateMode.INDEPENDENT):
            return StoppingDecision(
                should_stop=True,
                reason="single_pass_mode",
                convergence_score=1.0 if mode == DebateMode.SINGLE_LLM else 0.5,
                novelty_ratio=1.0,
                quality_delta=0.0,
                tokens_spent=tokens_spent,
                calls_spent=calls_spent,
                explanation=f"Mode {mode.value} executes a single pass without iterative debate rounds.",
            )

        current_round = rounds[-1]
        prev_round_args = rounds[-2].arguments if len(rounds) >= 2 else []
        all_prior_args = [a for r in rounds[:-1] for a in r.arguments]

        convergence = compute_convergence(current_round.arguments, prev_round_args)
        novelty = compute_novelty_ratio(current_round.arguments, all_prior_args)
        cur_q = estimate_round_quality(current_round.arguments)
        prev_q = estimate_round_quality(prev_round_args) if prev_round_args else 0.0
        quality_delta = round(cur_q - prev_q, 4)

        if tokens_spent >= token_budget:
            return StoppingDecision(
                should_stop=True,
                reason="token_budget_reached",
                convergence_score=convergence,
                novelty_ratio=novelty,
                quality_delta=quality_delta,
                tokens_spent=tokens_spent,
                calls_spent=calls_spent,
                explanation=f"Token budget exhausted ({tokens_spent} >= {token_budget}).",
            )

        if calls_spent >= call_budget:
            return StoppingDecision(
                should_stop=True,
                reason="call_budget_reached",
                convergence_score=convergence,
                novelty_ratio=novelty,
                quality_delta=quality_delta,
                tokens_spent=tokens_spent,
                calls_spent=calls_spent,
                explanation=f"Model call budget exhausted ({calls_spent} >= {call_budget}).",
            )

        debate_rounds_done = len(rounds) - 1
        if debate_rounds_done >= max_rounds:
            return StoppingDecision(
                should_stop=True,
                reason="max_rounds_reached",
                convergence_score=convergence,
                novelty_ratio=novelty,
                quality_delta=quality_delta,
                tokens_spent=tokens_spent,
                calls_spent=calls_spent,
                explanation=f"Reached configured max_rounds={max_rounds}.",
            )

        if mode != DebateMode.HYBRID_FULL:
            return StoppingDecision(
                should_stop=False,
                reason="continue",
                convergence_score=convergence,
                novelty_ratio=novelty,
                quality_delta=quality_delta,
                tokens_spent=tokens_spent,
                calls_spent=calls_spent,
                explanation="Fixed-round experiment continues until max_rounds or budget limit.",
            )

        if debate_rounds_done >= 1:
            unresolved_rebuttals = sum(
                1 for a in current_round.arguments for r in a.rebuttals if not r.resolved
            )
            if convergence >= self.convergence_threshold and unresolved_rebuttals == 0:
                return StoppingDecision(
                    should_stop=True,
                    reason="arguments_converged",
                    convergence_score=convergence,
                    novelty_ratio=novelty,
                    quality_delta=quality_delta,
                    tokens_spent=tokens_spent,
                    calls_spent=calls_spent,
                    explanation=(
                        f"Arguments converged (score={convergence:.2f} >= {self.convergence_threshold}) "
                        "with no unresolved rebuttals."
                    ),
                )
            if novelty < self.min_novelty_ratio:
                return StoppingDecision(
                    should_stop=True,
                    reason="no_new_evidence",
                    convergence_score=convergence,
                    novelty_ratio=novelty,
                    quality_delta=quality_delta,
                    tokens_spent=tokens_spent,
                    calls_spent=calls_spent,
                    explanation=(
                        f"No new evidence or objections surfaced (novelty={novelty:.2f} < {self.min_novelty_ratio})."
                    ),
                )
            if debate_rounds_done >= 2 and abs(quality_delta) < self.min_quality_delta:
                return StoppingDecision(
                    should_stop=True,
                    reason="diminishing_returns",
                    convergence_score=convergence,
                    novelty_ratio=novelty,
                    quality_delta=quality_delta,
                    tokens_spent=tokens_spent,
                    calls_spent=calls_spent,
                    explanation=(
                        f"Further debate not improving answer quality (delta={quality_delta:.3f})."
                    ),
                )

        return StoppingDecision(
            should_stop=False,
            reason="continue",
            convergence_score=convergence,
            novelty_ratio=novelty,
            quality_delta=quality_delta,
            tokens_spent=tokens_spent,
            calls_spent=calls_spent,
            explanation="Debate continues to refine reasoning and resolve open objections.",
        )
