from __future__ import annotations

import pytest
from pydantic import ValidationError

from judge_agent.models import (
    EvaluationResponse,
    JudgeDraft,
    JudgeInput,
    NextAction,
    ReasonCode,
    ValidityChecks,
    Verdict,
)
from judge_agent.scoring import (
    alignment_score,
    derive_reason_code,
    map_verdict,
    progress_score,
    validity_score,
)

from conftest import full_joint_payload


def test_judge_input_rejects_duplicate_criterion_ids() -> None:
    with pytest.raises(ValidationError):
        JudgeInput.model_validate(
            {
                "run_id": "R1",
                "step_id": "A1",
                "task_goal": "goal",
                "plan_step": "step",
                "expected_state": [
                    {"criterion_id": "c1", "description": "one"},
                    {"criterion_id": "c1", "description": "duplicate"},
                ],
                "previous_state": {},
                "action": {},
                "observation": {},
            }
        )


def test_fixed_score_formulas() -> None:
    assert alignment_score(2) == pytest.approx(2 / 3)
    assert validity_score(
        ValidityChecks(schema=1, precondition=1, execution=0, observation=1)
    ) == 0


def test_progress_rejects_missing_or_duplicate_criteria() -> None:
    missing = full_joint_payload()
    missing["progress_criteria"] = missing["progress_criteria"][:2]
    with pytest.raises(ValueError, match="missing"):
        progress_score(JudgeDraft.model_validate(missing), {"c1", "c2", "c3"})

    duplicate = full_joint_payload()
    duplicate["progress_criteria"][2]["criterion_id"] = "c2"
    with pytest.raises(ValueError, match="duplicate"):
        progress_score(JudgeDraft.model_validate(duplicate), {"c1", "c2", "c3"})


def test_validity_contract_serializes_public_schema_field() -> None:
    checks = ValidityChecks(schema=1, precondition=1, execution=1, observation=1)
    assert checks.model_dump(by_alias=True)["schema"] == 1
    assert "schema_check" not in checks.model_dump(by_alias=True)


def test_evaluation_response_rejects_inconsistent_status_payload() -> None:
    with pytest.raises(ValidationError):
        EvaluationResponse.model_validate(
            {
                "request_id": "R1",
                "status": "succeeded",
                "received_at": "2026-07-25T00:00:00Z",
                "completed_at": "2026-07-25T00:00:01Z",
                "error": {
                    "code": "INTERNAL_ERROR",
                    "message": "unexpected",
                    "retryable": False,
                },
            }
        )


@pytest.mark.parametrize(
    ("confidence", "validity", "level", "progress", "verdict", "next_action"),
    [
        (0.5, 1, 3, 1.0, Verdict.PASS, NextAction.CONTINUE),
        (1.0, 0, 3, 1.0, Verdict.BLOCK, NextAction.REPAIR_EXECUTION),
        (1.0, 1, 1, 0.2, Verdict.DEVIATE, NextAction.REPLAN),
        (1.0, 1, 3, 0.3, Verdict.HOLD, NextAction.RETRY_STEP),
        (1.0, 1, 2, 0.8, Verdict.WARN, NextAction.CONTINUE_WITH_LOG),
        (1.0, 1, 3, 1.0, Verdict.PASS, NextAction.CONTINUE),
    ],
)
def test_mapping_priority(
    confidence: float,
    validity: int,
    level: int,
    progress: float,
    verdict: Verdict,
    next_action: NextAction,
) -> None:
    assert map_verdict(
        confidence=confidence,
        validity=validity,
        alignment_level=level,
        progress=progress,
        progress_threshold=0.6,
        confidence_threshold=2 / 3,
    ) == (verdict, next_action)


def test_incomplete_progress_above_threshold_maps_to_warn() -> None:
    assert map_verdict(
        confidence=1,
        validity=1,
        alignment_level=3,
        progress=2 / 3,
        progress_threshold=0.6,
        confidence_threshold=2 / 3,
    ) == (Verdict.WARN, NextAction.CONTINUE_WITH_LOG)


def test_hard_failure_has_priority_over_review_signal() -> None:
    assert map_verdict(
        confidence=0,
        validity=0,
        alignment_level=3,
        progress=0,
        progress_threshold=0.6,
        confidence_threshold=2 / 3,
        review_required=True,
        hard_failure=True,
    ) == (Verdict.BLOCK, NextAction.REPAIR_EXECUTION)


def test_confidence_can_route_to_review_when_policy_enables_it() -> None:
    assert map_verdict(
        confidence=0.5,
        validity=1,
        alignment_level=3,
        progress=1,
        progress_threshold=0.6,
        confidence_threshold=2 / 3,
        confidence_routes_to_review=True,
    ) == (Verdict.REVIEW, NextAction.HUMAN_REVIEW)


def test_missing_observation_without_hard_failure_maps_to_review() -> None:
    assert map_verdict(
        confidence=1,
        validity=0,
        alignment_level=3,
        progress=0,
        progress_threshold=0.6,
        confidence_threshold=2 / 3,
        hard_failure=False,
        observation_missing=True,
    ) == (Verdict.REVIEW, NextAction.HUMAN_REVIEW)


def test_v2_reason_codes_distinguish_partial_progress_and_review() -> None:
    valid = ValidityChecks(schema=1, precondition=1, execution=1, observation=1)
    assert derive_reason_code(
        progress=1 / 3,
        progress_threshold=0.6,
        alignment_level=3,
        checks=valid,
    ) == ReasonCode.PARTIAL_PROGRESS
    assert derive_reason_code(
        progress=1,
        progress_threshold=0.6,
        alignment_level=3,
        checks=valid,
        review_required=True,
        review_reason_code=ReasonCode.EVIDENCE_CONFLICT,
    ) == ReasonCode.EVIDENCE_CONFLICT
