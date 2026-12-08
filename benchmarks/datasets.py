"""Dataset loaders for GSM8K, MATH, and GPQA (bundled offline subsets + optional Hugging Face loader)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

DATA_DIR = Path(__file__).resolve().parent / "data"


@dataclass
class BenchmarkItem:
    id: str
    dataset: str
    question: str
    answer: str


def _load_jsonl(path: Path, dataset_name: str, limit: int) -> list[BenchmarkItem]:
    items: list[BenchmarkItem] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            items.append(
                BenchmarkItem(
                    id=str(row["id"]),
                    dataset=dataset_name,
                    question=str(row["question"]),
                    answer=str(row["answer"]),
                )
            )
            if len(items) >= limit:
                break
    return items


def load_benchmark_dataset(
    name: Literal["gsm8k", "math", "gpqa"],
    limit: int = 10,
    use_hf: bool = False,
) -> list[BenchmarkItem]:
    """Load bundled evaluation split or optionally stream from Hugging Face `datasets`."""
    if not use_hf:
        file_map = {
            "gsm8k": DATA_DIR / "gsm8k_sample.jsonl",
            "math": DATA_DIR / "math_sample.jsonl",
            "gpqa": DATA_DIR / "gpqa_sample.jsonl",
        }
        return _load_jsonl(file_map[name], name, limit)

    try:
        from datasets import load_dataset
    except ImportError as exc:
        raise RuntimeError(
            "Hugging Face `datasets` package not installed. Install with: uv pip install -e '.[benchmarks]'"
        ) from exc

    items: list[BenchmarkItem] = []
    if name == "gsm8k":
        ds = load_dataset("openai/gsm8k", "main", split="test")
        for idx, row in enumerate(ds):
            if idx >= limit:
                break
            ans_match = re.search(r"####\s*([^\n]+)", row["answer"])
            ans = ans_match.group(1).strip() if ans_match else row["answer"].strip()
            items.append(BenchmarkItem(id=f"hf_gsm8k_{idx}", dataset="gsm8k", question=row["question"], answer=ans))
    elif name == "math":
        ds = load_dataset("hendrycks/competition_math", split="test")
        for idx, row in enumerate(ds):
            if idx >= limit:
                break
            boxed = re.search(r"\\boxed\{([^}]+)\}", row["solution"])
            ans = boxed.group(1).strip() if boxed else row["solution"].strip()
            items.append(BenchmarkItem(id=f"hf_math_{idx}", dataset="math", question=row["problem"], answer=ans))
    else:
        ds = load_dataset("Idavidrein/gpqa", "gpqa_diamond", split="train")
        for idx, row in enumerate(ds):
            if idx >= limit:
                break
            q = (
                f"{row['Question']} Options: A) {row['Correct Answer']}, "
                f"B) {row['Incorrect Answer 1']}, C) {row['Incorrect Answer 2']}, D) {row['Incorrect Answer 3']}. "
                "Answer with the option letter."
            )
            items.append(BenchmarkItem(id=f"hf_gpqa_{idx}", dataset="gpqa", question=q, answer="A"))
    return items
