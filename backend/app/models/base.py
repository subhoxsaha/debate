"""Base interfaces and structured JSON parsing helpers for model adapters."""

from __future__ import annotations

import json
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any

from backend.app.schemas import AgentRole


@dataclass
class ModelResponse:
    raw_text: str
    parsed_json: dict[str, Any] | None
    tokens_used: int
    latency_ms: float
    model_name: str
    structured_valid: bool


def extract_json_object(text: str) -> dict[str, Any] | None:
    """Extract and parse the first valid JSON object from model output."""
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)

    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except json.JSONDecodeError:
        pass

    match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
    if match:
        try:
            obj = json.loads(match.group(0))
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            return None
    return None


class ModelAdapter(ABC):
    """Abstract interface implemented by all model backends."""

    name: str

    @abstractmethod
    async def generate(
        self,
        *,
        role: AgentRole,
        system_prompt: str,
        user_prompt: str,
        context: dict[str, Any] | None = None,
        require_json: bool = True,
    ) -> ModelResponse:
        """Generate a response for a given agent role."""
