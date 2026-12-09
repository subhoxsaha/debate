"""Model registry resolving per-agent adapters, free LLM presets, and hardware/runtime readiness."""

from __future__ import annotations

import importlib.util
from typing import Any

import httpx

from backend.app.config import get_settings
from backend.app.models.api_adapter import OpenAICompatibleAdapter
from backend.app.models.base import ModelAdapter
from backend.app.models.local_hf_adapter import LocalHFAdapter
from backend.app.models.simulator_adapter import SimulatorAdapter
from backend.app.schemas import AgentRole, ApiOverrideConfig, DebateRequest, ModelStrategy

FREE_LLM_PRESETS: list[dict[str, Any]] = [
    {
        "id": "groq",
        "name": "Groq (Free Tier)",
        "base_url": "https://api.groq.com/openai/v1",
        "requires_key": True,
        "key_hint": "gsk_...",
        "models": [
            {"id": "llama-3.1-8b-instant", "label": "Llama 3.1 8B Instant (Fast Free)"},
            {"id": "llama-3.3-70b-versatile", "label": "Llama 3.3 70B Versatile (Free)"},
        ],
    },
    {
        "id": "gemini",
        "name": "Google Gemini (Free Tier)",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "requires_key": True,
        "key_hint": "AIza...",
        "models": [
            {"id": "gemini-flash-latest", "label": "Gemini Flash Latest (Auto Free)"},
            {"id": "gemini-flash-lite-latest", "label": "Gemini Flash-Lite Latest (Fast Free)"},
            {"id": "gemini-2.5-flash", "label": "Gemini 2.5 Flash"},
        ],
    },
    {
        "id": "openrouter",
        "name": "OpenRouter (:free Models)",
        "base_url": "https://openrouter.ai/api/v1",
        "requires_key": True,
        "key_hint": "sk-or-v1-...",
        "models": [
            {"id": "meta-llama/llama-3.3-70b-instruct:free", "label": "Llama 3.3 70B Instruct (:free)"},
            {"id": "google/gemma-3-27b-it:free", "label": "Gemma 3 27B IT (:free)"},
            {"id": "qwen/qwen-2.5-72b-instruct:free", "label": "Qwen 2.5 72B Instruct (:free)"},
        ],
    },
    {
        "id": "ollama",
        "name": "Local Ollama (Free Offline)",
        "base_url": "http://127.0.0.1:11434/v1",
        "requires_key": False,
        "key_hint": "No key required",
        "models": [
            {"id": "qwen2.5:3b", "label": "Qwen 2.5 3B (Local Free)"},
            {"id": "llama3.2:3b", "label": "Llama 3.2 3B (Local Free)"},
            {"id": "phi3:mini", "label": "Phi-3 Mini (Local Free)"},
        ],
    },
]


def _has_pkg(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


async def inspect_runtime_capabilities() -> dict[str, Any]:
    """Inspect real GPU, local HF packages, API credentials, Ollama, and free LLM presets."""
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

    api_ready = len(ollama_models) > 0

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
        "frontend_key_required": True,
        "local_model_id": settings.local_model_id,
        "ollama_models": ollama_models,
        "free_llm_presets": FREE_LLM_PRESETS,
    }


class ModelRegistry:
    """Maps agent roles to model adapters using frontend-supplied Free LLM API configs."""

    def _api_adapter_for_role(
        self,
        role: AgentRole,
        api_override: ApiOverrideConfig | None = None,
    ) -> OpenAICompatibleAdapter:
        if api_override is None:
            raise ValueError(
                "No frontend API configuration provided. Configure your key in Free LLM API."
            )

        preset = next((p for p in FREE_LLM_PRESETS if p["base_url"].rstrip("/") == api_override.base_url.rstrip("/")), None)
        allowed_models = {m["id"] for p in FREE_LLM_PRESETS for m in p["models"]}
        is_discovered_gemini = preset is not None and preset["id"] == "gemini" and api_override.model.startswith("gemini-")
        if preset is None or (api_override.model not in allowed_models and not is_discovered_gemini):
            raise ValueError("Only pre-defined free LLM providers and models are permitted.")
        if preset["requires_key"] and not api_override.api_key.strip():
            raise ValueError(
                f"API key required for {preset['name']}. Enter it in the frontend Free LLM API section."
            )

        fallback_models = [m["id"] for m in preset["models"] if m["id"] != api_override.model]
        return OpenAICompatibleAdapter(
            base_url=api_override.base_url,
            api_key=api_override.api_key,
            model=api_override.model,
            key_source="browser Free LLM API",
            fallback_models=fallback_models,
        )

    def resolve_with_fallback(
        self, request: DebateRequest
    ) -> tuple[dict[AgentRole, tuple[ModelAdapter, str]], list[str]]:
        """Resolve per-agent adapters with runtime hardware/credential fallbacks when allow_fallback=True."""
        notices: list[str] = []
        local_hf_ready = all(_has_pkg(p) for p in ("torch", "transformers", "bitsandbytes", "accelerate"))

        if request.model_strategy in (ModelStrategy.SHARED_LOCAL, ModelStrategy.HYBRID) and not local_hf_ready:
            if not request.allow_fallback:
                return self.resolve(request), notices
            if request.api_config is not None:
                try:
                    api_adapter = self._api_adapter_for_role(AgentRole.PROPOSER, request.api_config)
                    notices.append(
                        f"Local HF packages unavailable; fell back from {request.model_strategy.value} to API ({api_adapter.name})."
                    )
                    return {role: (api_adapter, api_adapter.name) for role in AgentRole}, notices
                except Exception:
                    pass
            sim = SimulatorAdapter("sim-local-fallback")
            notices.append(
                f"Local HF packages unavailable; fell back from {request.model_strategy.value} to {sim.name}."
            )
            return {role: (sim, sim.name) for role in AgentRole}, notices

        try:
            return self.resolve(request), notices
        except Exception as exc:
            if not request.allow_fallback:
                raise
            sim = SimulatorAdapter("sim-api-fallback")
            notices.append(
                f"{request.model_strategy.value.upper()} initialization failed ({exc}); fell back to {sim.name}."
            )
            return {role: (sim, sim.name) for role in AgentRole}, notices

    def resolve(self, request: DebateRequest) -> dict[AgentRole, tuple[ModelAdapter, str]]:
        strategy = request.model_strategy
        diversity = request.model_diversity_mode
        api_cfg = request.api_config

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
            if diversity == "same_model" or api_cfg is not None:
                shared_api = self._api_adapter_for_role(AgentRole.PROPOSER, api_cfg)
                return {role: (shared_api, shared_api.name) for role in AgentRole}
            resolved: dict[AgentRole, tuple[ModelAdapter, str]] = {}
            for role in AgentRole:
                adapter = self._api_adapter_for_role(role, None)
                resolved[role] = (adapter, adapter.name)
            return resolved

        # HYBRID: local 4-bit model for rapid proposer/critic/synth + external API for researcher/alternative/judge
        local = LocalHFAdapter()
        return {
            AgentRole.PROPOSER: (local, local.name),
            AgentRole.CRITIC: (local, local.name),
            AgentRole.RESEARCHER: (self._api_adapter_for_role(AgentRole.RESEARCHER, api_cfg), "api-researcher"),
            AgentRole.ALTERNATIVE: (self._api_adapter_for_role(AgentRole.ALTERNATIVE, api_cfg), "api-alternative"),
            AgentRole.JUDGE: (self._api_adapter_for_role(AgentRole.JUDGE, api_cfg), "api-judge"),
            AgentRole.SYNTHESIZER: (local, local.name),
        }
