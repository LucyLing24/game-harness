from __future__ import annotations

import asyncio
import time
from collections import defaultdict, deque
from typing import Any

from judge_agent.client import LLMResponse
from judge_agent.models import ModelCallRecord, TokenUsage


class QueueClient:
    def __init__(self, payloads: dict[str, list[dict[str, Any]]], delay: float = 0) -> None:
        self.payloads = defaultdict(deque, {key: deque(value) for key, value in payloads.items()})
        self.delay = delay
        self.calls: list[str] = []

    async def complete_json(self, *, role: str, system: str, user: str) -> LLMResponse:
        started = time.perf_counter()
        if self.delay:
            await asyncio.sleep(self.delay)
        self.calls.append(role)
        payload = self.payloads[role].popleft()
        return LLMResponse(
            payload=payload,
            record=ModelCallRecord(
                role=role,
                model="test-model",
                latency_seconds=time.perf_counter() - started,
                usage=TokenUsage(input_tokens=10, output_tokens=5),
                raw_output=payload,
            ),
        )


def full_joint_payload(level: int = 3, satisfied: int = 3, evidence: bool = True) -> dict:
    evidence_value = ["observation.status=success"] if evidence else []
    return {
        "progress_criteria": [
            {
                "criterion_id": f"c{index}",
                "satisfied": index <= satisfied,
                "evidence": evidence_value,
            }
            for index in range(1, 4)
        ],
        "alignment_level": level,
        "alignment_evidence": evidence_value,
        "validity_checks": {
            "schema": 1,
            "precondition": 1,
            "execution": 1,
            "observation": 1,
        },
        "validity_evidence": {
            "schema": evidence_value,
            "precondition": evidence_value,
            "execution": evidence_value,
            "observation": evidence_value,
        },
    }


def modular_payloads(repeats: int = 3) -> dict[str, list[dict]]:
    full = full_joint_payload()
    return {
        "progress": [
            {"progress_criteria": full["progress_criteria"]} for _ in range(repeats)
        ],
        "alignment": [
            {
                "alignment_level": full["alignment_level"],
                "alignment_evidence": full["alignment_evidence"],
            }
            for _ in range(repeats)
        ],
        "validity": [
            {
                "validity_checks": full["validity_checks"],
                "validity_evidence": full["validity_evidence"],
            }
            for _ in range(repeats)
        ],
    }

