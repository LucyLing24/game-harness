from __future__ import annotations

import os
from dataclasses import dataclass

from dotenv import load_dotenv

from .client import OpenAICompatibleClient


@dataclass(frozen=True)
class Settings:
    api_key: str
    base_url: str
    model: str
    temperature: float
    timeout_seconds: float

    @classmethod
    def from_env(cls) -> "Settings":
        load_dotenv()
        api_key = os.getenv("JUDGE_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError(
                "JUDGE_API_KEY is missing. Add it locally to .env; do not paste it into chat."
            )
        return cls(
            api_key=api_key,
            base_url=os.getenv("JUDGE_BASE_URL", "https://api.deepseek.com").strip(),
            model=os.getenv("JUDGE_MODEL", "deepseek-v4-pro").strip(),
            temperature=float(os.getenv("JUDGE_TEMPERATURE", "0.2")),
            timeout_seconds=float(os.getenv("JUDGE_TIMEOUT_SECONDS", "90")),
        )

    def build_client(self) -> OpenAICompatibleClient:
        return OpenAICompatibleClient(
            api_key=self.api_key,
            base_url=self.base_url,
            model=self.model,
            temperature=self.temperature,
            timeout_seconds=self.timeout_seconds,
        )

