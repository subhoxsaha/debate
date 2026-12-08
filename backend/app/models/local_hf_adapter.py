"""Local Hugging Face 4-bit quantized adapter optimized for NVIDIA RTX 2050 (4 GB VRAM)."""

from __future__ import annotations

import asyncio
import gc
import time
from typing import Any

from backend.app.config import get_settings
from backend.app.models.base import ModelAdapter, ModelResponse, extract_json_object
from backend.app.schemas import AgentRole


class LocalHFAdapter(ModelAdapter):
    """Sequential 4-bit NF4 quantized Transformers adapter with tight context caps for 4 GB VRAM."""

    _lock = asyncio.Lock()
    _cached_model_id: str | None = None
    _tokenizer: Any = None
    _model: Any = None

    def __init__(self, model_id: str | None = None) -> None:
        settings = get_settings()
        self.model_id = model_id or settings.local_model_id
        self.quantize_4bit = settings.local_quantization_4bit
        self.device_map = settings.local_device_map
        self.max_input_tokens = settings.local_max_input_tokens
        self.max_new_tokens = settings.local_max_new_tokens
        self.name = f"local-4bit:{self.model_id.split('/')[-1]}"

    def _unload_cached(self) -> None:
        if LocalHFAdapter._model is not None:
            del LocalHFAdapter._model
            LocalHFAdapter._model = None
        if LocalHFAdapter._tokenizer is not None:
            del LocalHFAdapter._tokenizer
            LocalHFAdapter._tokenizer = None
        LocalHFAdapter._cached_model_id = None
        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except ImportError:
            pass

    def _ensure_loaded(self) -> tuple[Any, Any]:
        if LocalHFAdapter._model is not None and LocalHFAdapter._cached_model_id == self.model_id:
            return LocalHFAdapter._tokenizer, LocalHFAdapter._model

        if LocalHFAdapter._model is not None:
            self._unload_cached()

        try:
            import torch
            from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
        except ImportError as exc:
            raise RuntimeError(
                "Local HF dependencies missing. Install with: uv pip install -e '.[local-hf]'"
            ) from exc

        tokenizer = AutoTokenizer.from_pretrained(self.model_id)
        if tokenizer.pad_token_id is None and tokenizer.eos_token_id is not None:
            tokenizer.pad_token = tokenizer.eos_token

        load_kwargs: dict[str, Any] = {"device_map": self.device_map}

        if self.quantize_4bit and torch.cuda.is_available():
            load_kwargs["quantization_config"] = BitsAndBytesConfig(
                load_in_4bit=True,
                bnb_4bit_quant_type="nf4",
                bnb_4bit_use_double_quant=True,
                bnb_4bit_compute_dtype=torch.float16,
            )
        else:
            load_kwargs["torch_dtype"] = torch.float16 if torch.cuda.is_available() else torch.float32

        model = AutoModelForCausalLM.from_pretrained(self.model_id, **load_kwargs)
        model.eval()

        LocalHFAdapter._cached_model_id = self.model_id
        LocalHFAdapter._tokenizer = tokenizer
        LocalHFAdapter._model = model
        return tokenizer, model

    def _infer_once(
        self,
        tokenizer: Any,
        model: Any,
        system_prompt: str,
        user_prompt: str,
        role: AgentRole,
    ) -> tuple[str, int]:
        import torch

        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        if hasattr(tokenizer, "apply_chat_template"):
            prompt_text = tokenizer.apply_chat_template(
                messages, tokenize=False, add_generation_prompt=True
            )
        else:
            prompt_text = f"System: {system_prompt}\nUser: {user_prompt}\nAssistant:"

        inputs = tokenizer(
            prompt_text,
            return_tensors="pt",
            truncation=True,
            max_length=self.max_input_tokens,
        )
        device = next(model.parameters()).device
        inputs = {k: v.to(device) for k, v in inputs.items()}
        input_len = int(inputs["input_ids"].shape[1])

        deterministic = role in (AgentRole.JUDGE, AgentRole.CRITIC)
        gen_kwargs: dict[str, Any] = {
            "max_new_tokens": self.max_new_tokens,
            "do_sample": not deterministic,
            "pad_token_id": tokenizer.pad_token_id or tokenizer.eos_token_id,
        }
        if not deterministic:
            gen_kwargs["temperature"] = 0.55
            gen_kwargs["top_p"] = 0.9

        with torch.no_grad():
            output_ids = model.generate(**inputs, **gen_kwargs)

        new_tokens = output_ids[0][input_len:]
        raw_text = tokenizer.decode(new_tokens, skip_special_tokens=True)
        total_tokens = input_len + int(new_tokens.shape[0])

        if torch.cuda.is_available():
            torch.cuda.empty_cache()

        return raw_text, total_tokens

    def _run_sync(
        self,
        system_prompt: str,
        user_prompt: str,
        role: AgentRole,
        require_json: bool,
    ) -> tuple[str, dict[str, Any] | None, int]:
        tokenizer, model = self._ensure_loaded()
        raw_text, total_tokens = self._infer_once(tokenizer, model, system_prompt, user_prompt, role)
        parsed = extract_json_object(raw_text) if require_json else None

        if require_json and parsed is None:
            repaired_text, repair_tokens = self._infer_once(
                tokenizer,
                model,
                "Convert the input into ONE valid JSON object. Return JSON only, no markdown.",
                raw_text,
                AgentRole.JUDGE,
            )
            total_tokens += repair_tokens
            repaired_parsed = extract_json_object(repaired_text)
            if repaired_parsed is not None:
                raw_text = repaired_text
                parsed = repaired_parsed

        return raw_text, parsed, total_tokens

    async def generate(
        self,
        *,
        role: AgentRole,
        system_prompt: str,
        user_prompt: str,
        context: dict[str, Any] | None = None,
        require_json: bool = True,
    ) -> ModelResponse:
        t0 = time.perf_counter()
        async with LocalHFAdapter._lock:
            raw_text, parsed, total_tokens = await asyncio.to_thread(
                self._run_sync, system_prompt, user_prompt, role, require_json
            )
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return ModelResponse(
            raw_text=raw_text,
            parsed_json=parsed,
            tokens_used=total_tokens,
            latency_ms=latency_ms,
            model_name=self.name,
            structured_valid=parsed is not None if require_json else True,
        )
