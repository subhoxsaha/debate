"""OpenAI-compatible async HTTP adapter with retries, response_format fallback, and JSON repair."""

from __future__ import annotations

import asyncio
import time
from typing import Any
from urllib.parse import urlsplit

import httpx

from backend.app.config import get_settings
from backend.app.models.base import ModelAdapter, ModelResponse, extract_json_object
from backend.app.schemas import AgentRole


def _sanitize_base_url(raw: str) -> str:
    cleaned = raw.strip().strip('"').strip("'").strip().rstrip("/")
    parsed = urlsplit(cleaned)
    host = parsed.hostname or ""
    if parsed.scheme not in ("http", "https") or not host or any(len(lbl) == 0 or len(lbl) > 63 for lbl in host.split(".")):
        raise ValueError(f"Invalid API base_url: {raw!r}. Expected a valid http(s)://host URL.")
    return cleaned


class OpenAICompatibleAdapter(ModelAdapter):
    """Calls any OpenAI-compatible `/chat/completions` endpoint asynchronously."""

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        model: str | None = None,
        timeout_seconds: float | None = None,
        max_retries: int | None = None,
        key_source: str = "server DEBATE_API_KEY env",
    ) -> None:
        settings = get_settings()
        self.base_url = _sanitize_base_url(base_url or settings.api_base_url)
        raw_key = api_key if api_key is not None else settings.api_key
        cleaned_key = raw_key.strip().strip('"').strip("'").strip()
        if cleaned_key.lower().startswith("bearer "):
            cleaned_key = cleaned_key[7:].strip()
        self.api_key = cleaned_key
        self.key_source = key_source
        self.model = (model or settings.api_model).strip()
        self.timeout_seconds = timeout_seconds or settings.api_timeout_seconds
        self.max_retries = max_retries if max_retries is not None else settings.api_max_retries
        self.name = f"api:{self.model}"

    async def _post_chat(
        self,
        client: httpx.AsyncClient,
        headers: dict[str, str],
        messages: list[dict[str, str]],
        role: AgentRole,
        use_response_format: bool,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.25 if role in (AgentRole.JUDGE, AgentRole.CRITIC) else 0.50,
            "max_tokens": 600,
        }
        if use_response_format:
            payload["response_format"] = {"type": "json_object"}

        last_exc: Exception | None = None
        for attempt in range(self.max_retries + 1):
            try:
                resp = await client.post(
                    f"{self.base_url}/chat/completions", headers=headers, json=payload
                )
                if resp.status_code == 400 and use_response_format:
                    # Provider may not support OpenAI `response_format`; retry without it
                    payload.pop("response_format", None)
                    use_response_format = False
                    resp = await client.post(
                        f"{self.base_url}/chat/completions", headers=headers, json=payload
                    )
                if resp.status_code == 401:
                    detail = ""
                    try:
                        err_body = resp.json()
                        detail = str(err_body.get("error", {}).get("message") or err_body.get("message") or "")
                    except Exception:
                        detail = resp.text[:200]
                    prefix = f"{self.api_key[:4]}..." if len(self.api_key) >= 4 else "empty"
                    raise RuntimeError(
                        f"401 Unauthorized from {self.base_url} ({detail or 'invalid or missing API key'}; "
                        f"source={self.key_source}, key_prefix={prefix}). "
                        "Verify a valid active API key in Free LLM API (or update DEBATE_API_KEY in Render)."
                    )
                if resp.status_code in (429, 500, 502, 503, 504) and attempt < self.max_retries:
                    await asyncio.sleep(0.6 * (2**attempt))
                    continue
                resp.raise_for_status()
                return resp.json()
            except (httpx.TimeoutException, httpx.NetworkError) as exc:
                last_exc = exc
                if attempt < self.max_retries:
                    await asyncio.sleep(0.6 * (2**attempt))
                    continue
                raise
        raise last_exc or RuntimeError("Chat completion request failed")

    async def generate(
        self,
        *,
        role: AgentRole,
        system_prompt: str,
        user_prompt: str,
        context: dict[str, Any] | None = None,
        require_json: bool = True,
    ) -> ModelResponse:
        is_local_host = (
            "localhost" in self.base_url
            or "127.0.0.1" in self.base_url
            or "0.0.0.0" in self.base_url
        )
        if not self.api_key and not is_local_host:
            raise RuntimeError(
                "DEBATE_API_KEY is not configured for remote OpenAI-compatible endpoint."
            )

        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]

        t0 = time.perf_counter()
        async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
            data = await self._post_chat(client, headers, messages, role, require_json)
            raw_text = data["choices"][0]["message"]["content"]
            usage = data.get("usage", {})
            tokens_used = int(
                usage.get("total_tokens")
                or (len(system_prompt.split()) + len(user_prompt.split()) + len(raw_text.split())) * 1.35
            )
            parsed = extract_json_object(raw_text) if require_json else None

            # Automatic JSON repair pass if model returned malformed JSON
            if require_json and parsed is None:
                repair_messages = [
                    {
                        "role": "system",
                        "content": "Fix the output into a single strictly valid JSON object. Return JSON only.",
                    },
                    {"role": "user", "content": raw_text},
                ]
                repair_data = await self._post_chat(client, headers, repair_messages, role, True)
                repaired_text = repair_data["choices"][0]["message"]["content"]
                parsed = extract_json_object(repaired_text)
                if parsed is not None:
                    raw_text = repaired_text
                repair_usage = repair_data.get("usage", {})
                tokens_used += int(repair_usage.get("total_tokens") or len(repaired_text.split()) * 1.35)

        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return ModelResponse(
            raw_text=raw_text,
            parsed_json=parsed,
            tokens_used=tokens_used,
            latency_ms=latency_ms,
            model_name=self.name,
            structured_valid=parsed is not None if require_json else True,
        )
