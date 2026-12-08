"""Application configuration for DEBATE AI engine, RTX 2050 constraints, and storage."""

from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings for DEBATE AI engine, RTX 2050 constraints, and storage."""

    model_config = SettingsConfigDict(
        env_prefix="DEBATE_",
        env_file=".env",
        extra="ignore",
    )

    @field_validator("postgres_dsn", "api_base_url", "api_key", "api_model", "local_model_id", mode="before")
    @classmethod
    def _strip_quotes_and_ws(cls, v: Any) -> Any:
        if isinstance(v, str):
            cleaned = v.strip().strip('"').strip("'").strip()
            return cleaned
        return v

    app_name: str = "DEBATE AI — Multi-Agent Reasoning Engine"
    debug: bool = False

    # Storage (SQLite default; PostgreSQL DSN also supported via psycopg if configured)
    database_path: str = str(Path(__file__).resolve().parents[2] / "debate_ai.db")
    postgres_dsn: str | None = None
    cors_origins: str = "*"
    frontend_dist_dir: str = str(Path(__file__).resolve().parents[2] / "frontend" / "dist")

    # Model strategy: simulator | shared_local | api | hybrid
    model_strategy: Literal["simulator", "shared_local", "api", "hybrid"] = "simulator"

    # RTX 2050 (4 GB VRAM) local Hugging Face settings
    local_model_id: str = "Qwen/Qwen2.5-1.5B-Instruct"
    local_quantization_4bit: bool = True
    local_device_map: str = "auto"
    local_max_input_tokens: int = 1536
    local_max_new_tokens: int = 384
    local_sequential_lock: bool = True

    # External API settings (OpenAI-compatible / Ollama / OpenRouter / Gemini OpenAI endpoint)
    api_base_url: str = "https://api.openai.com/v1"
    api_key: str = ""
    api_model: str = "gpt-4o-mini"
    api_timeout_seconds: float = 45.0
    api_max_retries: int = 2

    # Optional per-role API model overrides for true multi-model diversity
    api_proposer_model: str | None = None
    api_critic_model: str | None = None
    api_researcher_model: str | None = None
    api_alternative_model: str | None = None
    api_judge_model: str | None = None
    api_synthesizer_model: str | None = None

    # Debate engine defaults
    default_max_rounds: int = 3
    default_token_budget: int = 4500
    default_call_budget: int = 18
    convergence_threshold: float = 0.82
    min_novelty_ratio: float = 0.16
    min_quality_delta: float = 0.03


@lru_cache
def get_settings() -> Settings:
    """Return cached settings singleton."""
    return Settings()
