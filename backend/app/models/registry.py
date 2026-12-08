"""Model registry resolving per-agent adapters and probing live hardware/runtime readiness."""

from __future__ import annotations

import importlib.util
from typing import Any

import httpx

from backend.app.config import get_settings
from backend.app.models.api_adapter import OpenAICompatibleAdapter
from backend.app.models.base import ModelAdapter
from backend.app.models.local_hf_adapter import LocalHFAdapter
from backend.app.models.simulator_adapter import SimulatorAdapter
from backend.app.schemas import AgentRole, DebateRequest, ModelStrategy


def _has_pkg(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


async def inspect_runtime_capabilities() -> dict[str, Any]:
    """Inspect real GPU, local HF packages, API credentials, Ollama, and DB readiness."""
    settings = get_settings()

    gpu_info: dict[str, Any] = {"cuda_available": False, "device_name": None, "vram_mb": None}
    if _has_pkg("torch"):
        import torch

        if torch.cuda.is_available():
            props = torch.cuda.get_device_properties(0)
            gpu_info = {
                "cuda_available": True,
                "device_name": props.name,
                "vram_mb": round(props.total_memory / (1024 * 1024)),
            }

    local_hf_ready = all(_has_pkg(p) for p in ("torch", "transformers", "bitsandbytes", "accelerate"))

    ollama_models: list[str] = []
    try:
        async with httpx.AsyncClient(timeout=0.8) as client:
            resp = await client.get("http://127.0.0.1:11434/api/tags")
            if resp.status_code == 200:
                ollama_models = [m.get("name", "") for m in resp.json().get("models", [])]
    except Exception:
        pass

    is_local_api = "localhost" in settings.api_base_url or "127.0.0.1" in settings.api_base_url
    api_ready = bool(settings.api_key) or (is_local_api and len(ollama_models) > 0)

    return {
        "default_strategy": settings.model_strategy,
        "gpu": gpu_info,
        "packages": {
            "torch": _has_pkg("torch"),
            "transformers": _has_pkg("transformers"),
            "bitsandbytes": _has_pkg("bitsandbytes"),
            "accelerate": _has_pkg("accelerate"),
            "sympy": _has_pkg("sympy"),
            "psycopg": _has_pkg("psycopg"),
        },
        "strategies_ready": {
            "simulator": True,
            "shared_local": local_hf_ready,
            "api": api_ready,
            "hybrid": local_hf_ready and api_ready,
        },
        "local_model_id": settings.local_model_id,
        "api_base_url": settings.api_base_url,
        "api_model": settings.api_model,
        "ollama_models": ollama_models,
    }


class ModelRegistry:
    """Maps agent roles to model adapters while supporting per-role API overrides."""

    def _api_adapter_for_role(self, role: AgentRole) -> OpenAICompatibleAdapter:
        settings = get_settings()
        role_model_map = {
            AgentRole.PROPOSER: settings.api_proposer_model,
            AgentRole.CRITIC: settings.api_critic_model,
            AgentRole.RESEARCHER: settings.api_researcher_model,
            AgentRole.ALTERNATIVE: settings.api_alternative_model,
            AgentRole.JUDGE: settings.api_judge_model,
            AgentRole.SYNTHESIZER: settings.api_synthesizer_model,
        }
        model_name = role_model_map.get(role) or settings.api_model
        return OpenAICompatibleAdapter(model=model_name)

    def resolve(self, request: DebateRequest) -> dict[AgentRole, tuple[ModelAdapter, str]]:
        strategy = request.model_strategy
        diversity = request.model_diversity_mode

        if strategy == ModelStrategy.SIMULATOR:
            if diversity == "same_model":
                shared = SimulatorAdapter("sim-qwen2.5-1.5b-4bit")
                return {role: (shared, shared.name) for role in AgentRole}
            return {
                AgentRole.PROPOSER: (SimulatorAdapter("sim-proposer-3b"), "sim-proposer-3b"),
                AgentRole.CRITIC: (SimulatorAdapter("sim-critic-verifier"), "sim-critic-verifier"),
                AgentRole.RESEARCHER: (SimulatorAdapter("sim-researcher-api"), "sim-researcher-api"),
                AgentRole.ALTERNATIVE: (SimulatorAdapter("sim-alt-diverse"), "sim-alt-diverse"),
                AgentRole.JUDGE: (SimulatorAdapter("sim-judge-rubric"), "sim-judge-rubric"),
                AgentRole.SYNTHESIZER: (SimulatorAdapter("sim-synth-3b"), "sim-synth-3b"),
            }

        if strategy == ModelStrategy.SHARED_LOCAL:
            local = LocalHFAdapter()
            return {role: (local, local.name) for role in AgentRole}

        if strategy == ModelStrategy.API:
            if diversity == "same_model":
                shared_api = OpenAICompatibleAdapter()
                return {role: (shared_api, shared_api.name) for role in AgentRole}
            resolved: dict[AgentRole, tuple[ModelAdapter, str]] = {}
            for role in AgentRole:
                adapter = self._api_adapter_for_role(role)
                resolved[role] = (adapter, adapter.name)
            return resolved

        # HYBRID: local 4-bit model for rapid proposer/critic/synth + external API for researcher/alternative/judge
        local = LocalHFAdapter()
        return {
            AgentRole.PROPOSER: (local, local.name),
            AgentRole.CRITIC: (local, local.name),
            AgentRole.RESEARCHER: (self._api_adapter_for_role(AgentRole.RESEARCHER), "api-researcher"),
            AgentRole.ALTERNATIVE: (self._api_adapter_for_role(AgentRole.ALTERNATIVE), "api-alternative"),
            AgentRole.JUDGE: (self._api_adapter_for_role(AgentRole.JUDGE), "api-judge"),
            AgentRole.SYNTHESIZER: (local, local.name),
        }
