from __future__ import annotations

import asyncio
import time

import pytest

from judge_agent.evaluators import JudgeAgent
from judge_agent.models import (
    EvaluationErrorCode,
    EvaluationMode,
    EvaluationStatus,
    JudgeInput,
    NextAction,
    Verdict,
)

from conftest import QueueClient, full_joint_payload, modular_payloads


def sample_input() -> JudgeInput:
    return JudgeInput.model_validate(
        {
            "run_id": "R1",
            "step_id": "A1",
            "task_goal": "find three papers",
            "plan_step": "search papers",
            "expected_state": [
                {"criterion_id": "c1", "description": "search executed"},
                {"criterion_id": "c2", "description": "three papers"},
                {"criterion_id": "c3", "description": "links present"},
            ],
            "previous_state": "not started",
            "action": {"tool": "search"},
            "observation": {"status": "success", "count": 3},
        }
    )


def test_joint_evaluator_returns_complete_result() -> None:
    client = QueueClient({"joint": [full_joint_payload() for _ in range(3)]})
    result = asyncio.run(JudgeAgent(client).evaluate(sample_input(), EvaluationMode.JOINT))

    assert result.verdict == Verdict.PASS
    assert result.confidence == pytest.approx(1.0)
    assert result.stats.model_calls == 3
    assert result.stats.request_attempts == 3
    assert result.stats.total_tokens == 45
    assert result.input_fingerprint is not None
    assert len(result.input_fingerprint) == 64
    assert result.directive is not None
    assert result.directive.action == NextAction.CONTINUE
    assert result.directive.advance_plan is True
    assert client.calls == ["joint", "joint", "joint"]


def test_evaluator_accepts_mapping_input_and_string_mode() -> None:
    client = QueueClient({"joint": [full_joint_payload() for _ in range(3)]})
    record = sample_input().model_dump(mode="json")

    result = asyncio.run(JudgeAgent(client).evaluate(record, "joint"))

    assert result.verdict == Verdict.PASS


def test_modular_evaluator_runs_three_roles_in_parallel() -> None:
    client = QueueClient(modular_payloads(), delay=0.04)
    started = time.perf_counter()
    result = asyncio.run(JudgeAgent(client).evaluate(sample_input(), EvaluationMode.MODULAR))
    elapsed = time.perf_counter() - started

    assert result.verdict == Verdict.PASS
    assert result.stats.model_calls == 9
    assert elapsed < 0.28  # Three rounds, each with three concurrent 40 ms calls.
    assert client.calls.count("progress") == 3
    assert client.calls.count("alignment") == 3
    assert client.calls.count("validity") == 3


def test_low_evidence_coverage_sets_review_recommendation_without_overriding_verdict() -> None:
    client = QueueClient(
        {"joint": [full_joint_payload(evidence=False) for _ in range(3)]}
    )
    result = asyncio.run(JudgeAgent(client).evaluate(sample_input(), EvaluationMode.JOINT))

    assert result.agreement == pytest.approx(1.0)
    assert result.evidence_coverage == pytest.approx(0.0)
    assert result.confidence == pytest.approx(0.0)
    assert result.confidence_review_recommended is True
    assert result.verdict == Verdict.PASS


def test_two_of_three_agreement_reaches_confidence_threshold() -> None:
    client = QueueClient(
        {
            "joint": [
                full_joint_payload(level=3),
                full_joint_payload(level=3),
                full_joint_payload(level=1),
            ]
        }
    )
    result = asyncio.run(JudgeAgent(client).evaluate(sample_input(), EvaluationMode.JOINT))

    assert result.agreement == pytest.approx(2 / 3)
    assert result.confidence == pytest.approx(2 / 3)
    assert result.verdict == Verdict.PASS


def test_request_envelope_returns_traceable_success_response() -> None:
    client = QueueClient({"joint": [full_joint_payload() for _ in range(3)]})
    request = {
        "schema_version": "1.0",
        "request_id": "request-001",
        "mode": "joint",
        "input": sample_input().model_dump(mode="json"),
        "metadata": {"caller": "openclaw"},
    }

    response = asyncio.run(JudgeAgent(client).evaluate_request(request))

    assert response.status == EvaluationStatus.SUCCEEDED
    assert response.request_id == "request-001"
    assert response.metadata == {"caller": "openclaw"}
    assert response.result is not None
    assert response.error is None
    assert response.result.run_id == "R1"


def test_request_envelope_returns_validation_error_without_raising() -> None:
    client = QueueClient({})
    request = {
        "request_id": "invalid-001",
        "mode": "joint",
        "input": {"run_id": "R1"},
    }

    response = asyncio.run(JudgeAgent(client).evaluate_request(request))

    assert response.status == EvaluationStatus.FAILED
    assert response.request_id == "invalid-001"
    assert response.result is None
    assert response.error is not None
    assert response.error.code == EvaluationErrorCode.INVALID_REQUEST
    assert response.error.retryable is False
    assert response.error.details


def test_invalid_model_payload_returns_retryable_structured_error() -> None:
    invalid = full_joint_payload()
    invalid["progress_criteria"] = invalid["progress_criteria"][:1]
    client = QueueClient({"joint": [invalid]})
    request = {
        "request_id": "model-invalid-001",
        "input": sample_input().model_dump(mode="json"),
    }

    response = asyncio.run(JudgeAgent(client).evaluate_request(request))

    assert response.status == EvaluationStatus.FAILED
    assert response.error is not None
    assert response.error.code == EvaluationErrorCode.MODEL_RESPONSE_INVALID
    assert response.error.retryable is True


def test_evaluate_json_returns_error_for_invalid_json() -> None:
    response_json = asyncio.run(JudgeAgent(QueueClient({})).evaluate_json("{broken"))

    assert '"status":"failed"' in response_json
    assert '"code":"INVALID_REQUEST"' in response_json
