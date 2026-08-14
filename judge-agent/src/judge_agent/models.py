from __future__ import annotations

from datetime import datetime, timezone
from enum import StrEnum
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator


INTERFACE_SCHEMA_VERSION = "1.0"


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def new_request_id() -> str:
    return f"judge-{uuid4().hex}"


class EvaluationMode(StrEnum):
    JOINT = "joint"
    MODULAR = "modular"


class ReasonCode(StrEnum):
    NONE = "NONE"
    PARTIAL_PROGRESS = "PARTIAL_PROGRESS"
    EVIDENCE_MISSING = "EVIDENCE_MISSING"
    MINOR_SCOPE_DRIFT = "MINOR_SCOPE_DRIFT"
    GOAL_DRIFT = "GOAL_DRIFT"
    CONSTRAINT_CONFLICT = "CONSTRAINT_CONFLICT"
    TOOL_FAILURE = "TOOL_FAILURE"
    EVIDENCE_CONFLICT = "EVIDENCE_CONFLICT"
    OUTPUT_TRUNCATED = "OUTPUT_TRUNCATED"


class Verdict(StrEnum):
    PASS = "PASS"
    WARN = "WARN"
    HOLD = "HOLD"
    DEVIATE = "DEVIATE"
    BLOCK = "BLOCK"
    REVIEW = "REVIEW"


class NextAction(StrEnum):
    CONTINUE = "CONTINUE"
    CONTINUE_WITH_LOG = "CONTINUE_WITH_LOG"
    RETRY_STEP = "RETRY_STEP"
    REPLAN = "REPLAN"
    REPAIR_EXECUTION = "REPAIR_EXECUTION"
    HUMAN_REVIEW = "HUMAN_REVIEW"


class EvaluationStatus(StrEnum):
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class EvaluationErrorCode(StrEnum):
    INVALID_REQUEST = "INVALID_REQUEST"
    MODEL_TIMEOUT = "MODEL_TIMEOUT"
    MODEL_FAILURE = "MODEL_FAILURE"
    MODEL_RESPONSE_INVALID = "MODEL_RESPONSE_INVALID"
    INTERNAL_ERROR = "INTERNAL_ERROR"


class ExpectedCriterion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    criterion_id: str = Field(min_length=1)
    description: str = Field(min_length=1)


class JudgeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    run_id: str = Field(min_length=1)
    step_id: str = Field(min_length=1)
    agent_id: str | None = Field(default=None, min_length=1)
    parent_step_id: str | None = Field(default=None, min_length=1)
    attempt_index: int = Field(default=1, ge=1)
    task_goal: str = Field(min_length=1)
    plan_step: str = Field(min_length=1)
    expected_state: list[ExpectedCriterion] = Field(min_length=1)
    previous_state: dict[str, Any] | str
    action: dict[str, Any]
    observation: dict[str, Any]
    constraints: list[str] = Field(default_factory=list)
    context: dict[str, Any] = Field(default_factory=dict)
    metadata: dict[str, Any] = Field(default_factory=dict)
    progress_threshold: float = Field(default=0.6, ge=0, le=1)

    @model_validator(mode="after")
    def criterion_ids_are_unique(self) -> "JudgeInput":
        ids = [item.criterion_id for item in self.expected_state]
        if len(ids) != len(set(ids)):
            raise ValueError("expected_state criterion_id values must be unique")
        return self


class CriterionJudgment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    criterion_id: str
    satisfied: bool
    evidence: list[str] = Field(default_factory=list)


class ValidityChecks(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        populate_by_name=True,
        serialize_by_alias=True,
    )

    schema_check: int = Field(alias="schema", ge=0, le=1)
    precondition: int = Field(ge=0, le=1)
    execution: int = Field(ge=0, le=1)
    observation: int = Field(ge=0, le=1)

    def values(self) -> tuple[int, int, int, int]:
        return (self.schema_check, self.precondition, self.execution, self.observation)


class ValidityEvidence(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        populate_by_name=True,
        serialize_by_alias=True,
    )

    schema_evidence: list[str] = Field(default_factory=list, alias="schema")
    precondition: list[str] = Field(default_factory=list)
    execution: list[str] = Field(default_factory=list)
    observation: list[str] = Field(default_factory=list)

    def values(self) -> tuple[list[str], list[str], list[str], list[str]]:
        return (
            self.schema_evidence,
            self.precondition,
            self.execution,
            self.observation,
        )


class JudgeDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    progress_criteria: list[CriterionJudgment]
    alignment_level: int = Field(ge=0, le=3)
    alignment_evidence: list[str] = Field(default_factory=list)
    validity_checks: ValidityChecks
    validity_evidence: ValidityEvidence
    review_required: bool = False
    review_reason_code: ReasonCode = ReasonCode.NONE
    warning_required: bool = False
    warning_reason_code: ReasonCode = ReasonCode.NONE


class ProgressAssessment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    progress_criteria: list[CriterionJudgment]


class AlignmentAssessment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    alignment_level: int = Field(ge=0, le=3)
    alignment_evidence: list[str] = Field(default_factory=list)
    warning_required: bool = False
    warning_reason_code: ReasonCode = ReasonCode.NONE


class ValidityAssessment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    validity_checks: ValidityChecks
    validity_evidence: ValidityEvidence
    review_required: bool = False
    review_reason_code: ReasonCode = ReasonCode.NONE


class TokenUsage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.output_tokens


class ModelCallRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: str
    model: str
    latency_seconds: float = Field(ge=0)
    attempts: int = Field(default=1, ge=1)
    usage: TokenUsage = Field(default_factory=TokenUsage)
    raw_output: dict[str, Any]


class DraftRun(BaseModel):
    model_config = ConfigDict(extra="forbid")

    repeat_index: int = Field(ge=0)
    draft: JudgeDraft
    progress_score: float = Field(ge=0, le=1)
    alignment_score: float = Field(ge=0, le=1)
    validity_score: int = Field(ge=0, le=1)
    reason_code: ReasonCode
    evidence_coverage: float = Field(ge=0, le=1)
    model_calls: list[ModelCallRecord]


class EvaluationStats(BaseModel):
    model_config = ConfigDict(extra="forbid")

    duration_seconds: float = Field(ge=0)
    model_calls: int = Field(ge=0)
    request_attempts: int | None = Field(default=None, ge=0)
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.output_tokens


class DecisionDirective(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: NextAction
    advance_plan: bool
    requires_human_review: bool
    target_step_id: str | None = None
    instruction: str = Field(min_length=1)


class JudgeResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: str = INTERFACE_SCHEMA_VERSION
    evaluation_id: str = Field(default_factory=new_request_id)
    evaluated_at: datetime = Field(default_factory=utc_now)
    input_fingerprint: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    run_id: str
    step_id: str
    mode: EvaluationMode
    progress_score: float = Field(ge=0, le=1)
    progress_criteria: list[CriterionJudgment]
    alignment_level: int = Field(ge=0, le=3)
    alignment_score: float = Field(ge=0, le=1)
    validity_checks: ValidityChecks
    validity_score: int = Field(ge=0, le=1)
    review_required: bool = False
    warning_required: bool = False
    agreement: float = Field(ge=0, le=1)
    evidence_coverage: float = Field(ge=0, le=1)
    confidence: float = Field(ge=0, le=1)
    confidence_review_recommended: bool = False
    reason_code: ReasonCode
    verdict: Verdict
    next_action: NextAction
    directive: DecisionDirective | None = None
    evidence: list[str]
    raw_runs: list[DraftRun]
    stats: EvaluationStats


class EvaluationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: str = Field(
        default=INTERFACE_SCHEMA_VERSION,
        pattern=r"^1\.0$",
    )
    request_id: str = Field(default_factory=new_request_id, min_length=1)
    mode: EvaluationMode = EvaluationMode.JOINT
    input: JudgeInput
    metadata: dict[str, Any] = Field(default_factory=dict)


class EvaluationError(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: EvaluationErrorCode
    message: str = Field(min_length=1)
    retryable: bool
    details: list[dict[str, Any]] = Field(default_factory=list)


class EvaluationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: str = INTERFACE_SCHEMA_VERSION
    request_id: str = Field(min_length=1)
    status: EvaluationStatus
    received_at: datetime
    completed_at: datetime
    metadata: dict[str, Any] = Field(default_factory=dict)
    result: JudgeResult | None = None
    error: EvaluationError | None = None

    @model_validator(mode="after")
    def result_and_error_match_status(self) -> "EvaluationResponse":
        if self.status == EvaluationStatus.SUCCEEDED:
            if self.result is None or self.error is not None:
                raise ValueError("succeeded response requires result and forbids error")
        elif self.result is not None or self.error is None:
            raise ValueError("failed response requires error and forbids result")
        return self


class ExpectedLabel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    progress_score: float = Field(ge=0, le=1)
    progress_criteria: dict[str, bool] = Field(default_factory=dict)
    alignment_level: int = Field(ge=0, le=3)
    validity_score: int = Field(ge=0, le=1)
    validity_checks: ValidityChecks | None = None
    review_required: bool = False
    warning_required: bool = False
    reason_code: ReasonCode
    verdict: Verdict
    rationale: str = Field(min_length=1)


class BenchmarkCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str = Field(min_length=1)
    input: JudgeInput
    expected: ExpectedLabel
