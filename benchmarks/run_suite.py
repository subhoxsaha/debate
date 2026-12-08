"""CLI runner for DEBATE AI E1-E6 benchmark experiments."""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

from backend.app.schemas import ModelStrategy
from benchmarks.experiments import run_experiment_suite


def main() -> None:
    parser = argparse.ArgumentParser(description="Run DEBATE AI E1-E6 benchmark suite.")
    parser.add_argument("--dataset", choices=["gsm8k", "math", "gpqa", "all"], default="all")
    parser.add_argument("--budget", type=int, default=4000, help="Token budget per problem")
    parser.add_argument("--limit", type=int, default=10, help="Max items per dataset")
    parser.add_argument(
        "--strategy",
        choices=["simulator", "shared_local", "api", "hybrid"],
        default="simulator",
    )
    parser.add_argument("--hf", action="store_true", help="Load full datasets from Hugging Face")
    parser.add_argument("--output", type=str, default="benchmarks/results_latest.json")
    args = parser.parse_args()

    result = asyncio.run(
        run_experiment_suite(
            dataset=args.dataset,
            token_budget=args.budget,
            max_items_per_dataset=args.limit,
            model_strategy=ModelStrategy(args.strategy),
            use_hf=args.hf,
        )
    )

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")

    print(f"\nBenchmark Run: {result['run_id']} (Token Budget: {args.budget})")
    print(f"{'Exp':<4} {'Dataset':<8} {'Acc':>7} {'Quality':>8} {'Unsup':>7} {'Tokens':>8} {'Calls':>6} {'Rounds':>7}")
    print("-" * 66)
    for row in result["summaries"]:
        print(
            f"{row['experiment_id']:<4} {row['dataset']:<8} "
            f"{row['accuracy']*100:>6.1f}% {row['reasoning_quality']:>8.3f} "
            f"{row['unsupported_claim_rate']:>7.3f} {row['avg_tokens']:>8.1f} "
            f"{row['avg_calls']:>6.2f} {row['avg_rounds']:>7.2f}"
        )
    print(f"\nSaved full JSON report to {out_path}")


if __name__ == "__main__":
    main()
