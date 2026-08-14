from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass
from typing import Any, Protocol

from .models import ModelCallRecord, TokenUsage


@dataclass(frozen=True)
class LLMResponse:
    payload: dict[str, Any]
    record: ModelCallRecord


class JudgeLLMClient(Protocol):
    async def complete_json(self, *, role: str, system: str, user: str) -> LLMResponse: ...


def parse_json_object(content: str) -> dict[str, Any]:
    text = content.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    payload = json.loads(text)
    if not isinstance(payload, dict):
        raise ValueError("model response must be a JSON object")
    return payload


class OpenAICompatibleClient:
    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        model: str,
        temperature: float = 0.2,
        timeout_seconds: float = 90,
        max_retries: int = 2,
    ) -> None:
        try:
            from openai import AsyncOpenAI
        except ImportError as exc:
            raise RuntimeError("Install project dependencies before using the live client") from exc

        self._client = AsyncOpenAI(
            api_key=api_key,
            base_url=base_url,
            timeout=timeout_seconds,
            max_retries=0,
        )
        self.model = model
        self.temperature = temperature
        self.max_retries = max_retries

    async def complete_json(self, *, role: str, system: str, user: str) -> LLMResponse:
        last_error: Exception | None = None
        for attempt in range(self.max_retries + 1):
            started = time.perf_counter()
            try:
                response = await self._client.chat.completions.create(
                    model=self.model,
                    temperature=self.temperature,
                    response_format={"type": "json_object"},
                    messages=[
                        {"role": "system", "content": system},
                        {"role": "user", "content": user},
                    ],
                )
                latency = time.perf_counter() - started
                content = response.choices[0].message.content or ""
                payload = parse_json_object(content)
                usage = TokenUsage(
                    input_tokens=getattr(response.usage, "prompt_tokens", 0) or 0,
                    output_tokens=getattr(response.usage, "completion_tokens", 0) or 0,
                )
                return LLMResponse(
                    payload=payload,
                    record=ModelCallRecord(
                        role=role,
                        model=self.model,
                        latency_seconds=latency,
                        attempts=attempt + 1,
                        usage=usage,
                        raw_output=payload,
                    ),
                )
            except Exception as exc:  # API libraries expose provider-specific errors.
                last_error = exc
                if attempt < self.max_retries:
                    await asyncio.sleep(2**attempt)
        raise RuntimeError(f"{role} failed after {self.max_retries + 1} attempts") from last_error
