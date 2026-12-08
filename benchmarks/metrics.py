"""Answer normalization and SymPy-backed evaluation metrics for DEBATE AI experiments."""

from __future__ import annotations

import re

from backend.app.engine.verifier import are_answers_equivalent
from backend.app.schemas import DebateSession, ExperimentSummary


def normalize_answer(raw: str | None) -> str:
    if not raw:
        return ""
    text = raw.strip().lower()
    mc_match = re.fullmatch(r"(?:option\s*)?([a-d])\)?\.?", text)
    if mc_match:
        return mc_match.group(1).upper()

    cleaned = text.replace(",", "").replace("$", "")
    num_match = re.search(r"-?\d+(?:\.\d+)?", cleaned)
    if num_match:
        val = float(num_match.group(0))
        return str(int(val)) if val.is_integer() else f"{val:.4g}"
    return cleaned


def is_answer_correct(predicted: str | None, ground_truth: str) -> bool:
    if are_answers_equivalent(predicted, ground_truth):
        return True
    pred_norm = normalize_answer(predicted)
    gt_norm = normalize_answer(ground_truth)
    if not pred_norm or not gt_norm:
        return False
    return pred_norm == gt_norm


def summarize_experiment(
    *,
    experiment_id: str,
    system_name: str,
    dataset: str,
    sessions: list[DebateSession],
    ground_truths: list[str],
    token_budget: int,
) -> ExperimentSummary:
    n = max(1, len(sessions))
    correct = 0
    for sess, gt in zip(sessions, ground_truths):
        pred = sess.synthesis.extracted_answer if sess.synthesis else None
        if not pred and sess.rounds and sess.rounds[-1].arguments:
            pred = sess.rounds[-1].arguments[-1].proposed_answer
        if is_answer_correct(pred, gt):
            correct += 1

    avg_quality = sum(s.metrics.reasoning_quality_score for s in sessions) / n
    avg_unsupported = sum(s.metrics.unsupported_claim_rate for s in sessions) / n
    avg_tokens = sum(s.metrics.total_tokens for s in sessions) / n
    avg_calls = sum(s.metrics.model_calls for s in sessions) / n
    avg_latency = sum(s.metrics.total_latency_ms for s in sessions) / n
    avg_rounds = sum(s.metrics.rounds_executed for s in sessions) / n

    stop_reasons: dict[str, int] = {}
    for s in sessions:
        r = s.metrics.stop_reason
        stop_reasons[r] = stop_reasons.get(r, 0) + 1

    return ExperimentSummary(
        experiment_id=experiment_id,
        system_name=system_name,
        dataset=dataset,
        items_evaluated=len(sessions),
        accuracy=round(correct / n, 4),
        reasoning_quality=round(avg_quality, 4),
        unsupported_claim_rate=round(avg_unsupported, 4),
        avg_tokens=round(avg_tokens, 1),
        avg_calls=round(avg_calls, 2),
        avg_latency_ms=round(avg_latency, 2),
        avg_rounds=round(avg_rounds, 2),
        token_budget=token_budget,
        details={"stop_reasons": stop_reasons},
    )
