"""OpenAI-compatible async HTTP adapter with retries, Gemini 404 fallback, and JSON repair."""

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
    """Calls OpenAI-compatible `/chat/completions` endpoints with retries, Gemini 404 fallback, and model failover."""

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str = "",
        model: str | None = None,
        timeout_seconds: float | None = None,
        max_retries: int | None = None,
        key_source: str = "browser Free LLM API",
        fallback_models: list[str] | None = None,
    ) -> None:
        settings = get_settings()
        self.base_url = _sanitize_base_url(base_url or settings.api_base_url)
        cleaned_key = (api_key or "").strip().strip('"').strip("'").strip()
        if cleaned_key.lower().startswith("bearer "):
            cleaned_key = cleaned_key[7:].strip()
        self.api_key = cleaned_key
        self.key_source = key_source
        self.model = (model or settings.api_model).strip()
        self.fallback_models = [m.strip() for m in (fallback_models or []) if m and m.strip() != self.model]
        self.timeout_seconds = timeout_seconds or settings.api_timeout_seconds
        self.max_retries = max_retries if max_retries is not None else settings.api_max_retries
        self.name = f"api:{self.model}"
        self.last_fallback_reason: str | None = None

    def _is_gemini(self) -> bool:
        return "generativelanguage.googleapis.com" in self.base_url

    async def _discover_gemini_models(self, client: httpx.AsyncClient) -> list[str]:
        """Fetch live generateContent-capable models from Google Gemini API."""
        try:
            resp = await client.get(
                "https://generativelanguage.googleapis.com/v1beta/models",
                params={"key": self.api_key},
            )
            if resp.status_code != 200:
                return []
            models = resp.json().get("models", [])
            names: list[str] = []
            for m in models:
                methods = m.get("supportedGenerationMethods") or []
                name = str(m.get("name", "")).removeprefix("models/")
                if "generateContent" in methods and "gemini" in name and "embedding" not in name and "tts" not in name and "image" not in name:
                    names.append(name)
            # Prioritize flash models first (newest / latest aliases at top)
            names.sort(key=lambda n: (0 if "flash" in n else 1, 0 if "latest" in n else 1, n), reverse=False)
            return names
        except Exception:
            return []

    async def _post_gemini_native(
        self,
        client: httpx.AsyncClient,
        model_name: str,
        messages: list[dict[str, str]],
        role: AgentRole,
        require_json: bool,
    ) -> dict[str, Any]:
        """Fallback directly to Google Gemini v1beta native `:generateContent` REST endpoint."""
        sys_parts = [m["content"] for m in messages if m["role"] == "system"]
        user_parts = [m["content"] for m in messages if m["role"] != "system"]
        body: dict[str, Any] = {
            "contents": [{"role": "user", "parts": [{"text": "\n\n".join(user_parts)}]}],
            "generationConfig": {
                "temperature": 0.25 if role in (AgentRole.JUDGE, AgentRole.CRITIC) else 0.50,
                "maxOutputTokens": 650,
            },
        }
        if sys_parts:
            body["systemInstruction"] = {"parts": [{"text": "\n\n".join(sys_parts)}]}
        if require_json:
            body["generationConfig"]["responseMimeType"] = "application/json"

        resp = await client.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent",
            params={"key": self.api_key},
            json=body,
        )
        resp.raise_for_status()
        raw = resp.json()
        text = (
            raw.get("candidates", [{}])[0]
            .get("content", {})
            .get("parts", [{}])[0]
            .get("text", "")
        )
        meta = raw.get("usageMetadata") or {}
        total_tok = int(meta.get("totalTokenCount") or 0)
        return {
            "choices": [{"message": {"content": text}}],
            "usage": {"total_tokens": total_tok},
        }

    async def _post_single_model(
        self,
        client: httpx.AsyncClient,
        headers: dict[str, str],
        target_model: str,
        messages: list[dict[str, str]],
        role: AgentRole,
        use_response_format: bool,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": target_model,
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
                        "Check your key in the frontend Free LLM API section."
                    )
                if resp.status_code == 404 and self._is_gemini():
                    # Discover active Gemini models on this key & try OpenAI/native endpoint
                    discovered = await self._discover_gemini_models(client)
                    candidates = [m for m in discovered if m != target_model][:3]
                    if not candidates:
                        candidates = [target_model, "gemini-flash-latest"]
                    for cand in candidates:
                        try:
                            out = await self._post_gemini_native(
                                client, cand, messages, role, use_response_format
                            )
                            self.model = cand
                            self.name = f"api:{cand}"
                            return out
                        except httpx.HTTPStatusError:
                            continue
                if resp.status_code in (429, 500, 502, 503, 504) and attempt < self.max_retries:
                    retry_after = 0.0
                    raw_ra = resp.headers.get("Retry-After")
                    if raw_ra:
                        try:
                            retry_after = min(3.0, max(0.2, float(raw_ra)))
                        except ValueError:
                            retry_after = 0.0
                    await asyncio.sleep(retry_after or 0.6 * (2**attempt))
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

    async def _post_chat(
        self,
        client: httpx.AsyncClient,
        headers: dict[str, str],
        messages: list[dict[str, str]],
        role: AgentRole,
        use_response_format: bool,
    ) -> dict[str, Any]:
        candidates = [self.model, *self.fallback_models]
        last_exc: Exception | None = None
        for idx, cand in enumerate(candidates):
            try:
                out = await self._post_single_model(client, headers, cand, messages, role, use_response_format)
                if idx > 0:
                    self.last_fallback_reason = f"Primary model failed; switched to {cand}"
                    self.model = cand
                    self.name = f"api:{cand}"
                return out
            except RuntimeError:
                # 401 Unauthorized or explicit credential errors shouldn't retry across sibling models
                raise
            except (httpx.HTTPStatusError, httpx.TimeoutException, httpx.NetworkError) as exc:
                last_exc = exc
                status = getattr(getattr(exc, "response", None), "status_code", None)
                if status in (400, 404, 429, 500, 502, 503, 504) or isinstance(
                    exc, (httpx.TimeoutException, httpx.NetworkError)
                ):
                    if idx + 1 < len(candidates):
                        continue
                raise
        raise last_exc or RuntimeError("Chat completion request failed across all candidate models")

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
                "API key missing. Enter your free API key in the frontend Free LLM API section."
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
