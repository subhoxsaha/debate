"""E1-E6 experimental ablation suite comparing single LLM, fixed debate, and proposed DEBATE AI."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Callable, Literal
from uuid import uuid4

from backend.app.engine.graph import DebateOrchestrator
from backend.app.schemas import (
    ApiOverrideConfig,
    DebateMode,
    DebateRequest,
    DebateSession,
    ExperimentSummary,
    ModelStrategy,
)
from backend.app.storage import DebateRepository
from benchmarks.datasets import load_benchmark_dataset
from benchmarks.metrics import summarize_experiment

EXPERIMENT_SPECS: dict[str, tuple[str, DebateMode, int]] = {
    "E1": ("Single LLM", DebateMode.SINGLE_LLM, 1),
    "E2": ("Multiple Independent Agents", DebateMode.INDEPENDENT, 1),
    "E3": ("Fixed-Round Debate (Unstructured)", DebateMode.FIXED_DEBATE, 3),
    "E4": ("Debate w/ Structured Criticism", DebateMode.STRUCTURED_DEBATE, 3),
    "E5": ("Adaptive Agent Selection", DebateMode.ADAPTIVE_FIXED, 3),
    "E6": ("Full Proposed DEBATE AI", DebateMode.HYBRID_FULL, 3),
}


async def run_experiment_suite(
    *,
    dataset: Literal["gsm8k", "math", "gpqa", "all"] = "all",
    experiments: list[str] | None = None,
    token_budget: int = 4000,
    max_items_per_dataset: int = 10,
    model_strategy: ModelStrategy = ModelStrategy.SIMULATOR,
    api_config: ApiOverrideConfig | None = None,
    use_hf: bool = False,
    progress_callback: Callable[[float, str], None] | None = None,
    repo: DebateRepository | None = None,
) -> dict[str, object]:
    """Execute E1-E6 experiments across selected benchmarks and store aggregate summaries."""
    repo = repo or DebateRepository()
    orchestrator = DebateOrchestrator(repo=repo)

    target_datasets: list[Literal["gsm8k", "math", "gpqa"]] = (
        ["gsm8k", "math", "gpqa"] if dataset == "all" else [dataset]
    )
    selected_exps = experiments or ["E1", "E2", "E3", "E4", "E5", "E6"]

    summaries: list[ExperimentSummary] = []
    total_steps = max(1, len(target_datasets) * len(selected_exps))
    completed_steps = 0

    for ds_name in target_datasets:
        items = load_benchmark_dataset(ds_name, limit=max_items_per_dataset, use_hf=use_hf)
        for exp_id in selected_exps:
            sys_name, mode, max_rounds = EXPERIMENT_SPECS[exp_id]
            if progress_callback is not None:
                progress_callback(completed_steps / total_steps, f"Running {exp_id} on {ds_name.upper()}...")
            sessions: list[DebateSession] = []
            gts: list[str] = []
            for item in items:
                req = DebateRequest(
                    question=item.question,
                    mode=mode,
                    model_strategy=model_strategy,
                    model_diversity_mode="hybrid" if exp_id in ("E5", "E6") else "same_model",
                    max_rounds=max_rounds,
                    token_budget=token_budget,
                    call_budget=max(4, token_budget // 180),
                    ground_truth_hint=item.answer if model_strategy == ModelStrategy.SIMULATOR else None,
                    api_config=api_config,
                )
                sess = await orchestrator.run(req, persist=False)
                sessions.append(sess)
                gts.append(item.answer)

            summary = summarize_experiment(
                experiment_id=exp_id,
                system_name=sys_name,
                dataset=ds_name,
                sessions=sessions,
                ground_truths=gts,
                token_budget=token_budget,
            )
            summaries.append(summary)
            completed_steps += 1
            if progress_callback is not None:
                progress_callback(completed_steps / total_steps, f"Finished {exp_id} on {ds_name.upper()}")

    # Also compute overall macro-average across datasets per experiment if multiple datasets run
    if len(target_datasets) > 1:
        for exp_id in selected_exps:
            ds_rows = [s for s in summaries if s.experiment_id == exp_id]
            if not ds_rows:
                continue
            k = len(ds_rows)
            summaries.append(
                ExperimentSummary(
                    experiment_id=exp_id,
                    system_name=ds_rows[0].system_name,
                    dataset="overall",
                    items_evaluated=sum(r.items_evaluated for r in ds_rows),
                    accuracy=round(sum(r.accuracy for r in ds_rows) / k, 4),
                    reasoning_quality=round(sum(r.reasoning_quality for r in ds_rows) / k, 4),
                    unsupported_claim_rate=round(sum(r.unsupported_claim_rate for r in ds_rows) / k, 4),
                    avg_tokens=round(sum(r.avg_tokens for r in ds_rows) / k, 1),
                    avg_calls=round(sum(r.avg_calls for r in ds_rows) / k, 2),
                    avg_latency_ms=round(sum(r.avg_latency_ms for r in ds_rows) / k, 2),
                    avg_rounds=round(sum(r.avg_rounds for r in ds_rows) / k, 2),
                    token_budget=token_budget,
                )
            )

    run_id = f"bench_{str(uuid4())[:8]}"
    created_at = datetime.now(timezone.utc).isoformat()
    repo.save_benchmark_run(
        run_id=run_id,
        created_at=created_at,
        token_budget=token_budget,
        summaries=summaries,
    )
    return {
        "run_id": run_id,
        "created_at": created_at,
        "token_budget": token_budget,
        "summaries": [s.model_dump() for s in summaries],
    }
