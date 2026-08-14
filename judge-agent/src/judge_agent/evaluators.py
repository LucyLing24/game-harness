from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from pydantic import ValidationError

from .client import JudgeLLMClient, LLMResponse
from .models import (
    AlignmentAssessment,
    DecisionDirective,
    DraftRun,
    EvaluationError,
    EvaluationErrorCode,
    EvaluationMode,
    EvaluationRequest,
    EvaluationResponse,
    EvaluationStats,
    EvaluationStatus,
    JudgeDraft,
    JudgeInput,
    JudgeResult,
    NextAction,
    ProgressAssessment,
    ValidityAssessment,
    new_request_id,
    utc_now,
)
from .prompts import alignment_prompt, joint_prompt, progress_prompt, validity_prompt
from .scoring import (
    alignment_score,
    derive_reason_code,
    evidence_coverage,
    majority_runs,
    majority_validity_checks,
    map_verdict,
    merge_evidence,
    progress_score,
    validity_score,
)


@dataclass(frozen=True)
class JudgeConfig:
    repeats: int = 3
    confidence_threshold: float = 2 / 3
    confidence_routes_to_review: bool = False

    def __post_init__(self) -> None:
        if self.repeats < 1:
            raise ValueError("repeats must be at least 1")
        if not 0 <= self.confidence_threshold <= 1:
            raise ValueError("confidence_threshold must be between 0 and 1")


class JudgeAgent:
    def __init__(self, client: JudgeLLMClient, config: JudgeConfig | None = None) -> None:
        self.client = client
        self.config = config or JudgeConfig()

    async def evaluate(
        self,
        record: JudgeInput | Mapping[str, Any],
        mode: EvaluationMode | str = EvaluationMode.JOINT,
    ) -> JudgeResult:
        if not isinstance(record, JudgeInput):
            record = JudgeInput.model_validate(record)
        mode = EvaluationMode(mode)
        started = time.perf_counter()
        runs: list[DraftRun] = []
        expected_ids = {item.criterion_id for item in record.expected_state}

        for repeat_index in range(self.config.repeats):
            if mode == EvaluationMode.JOINT:
                draft, calls = await self._joint_once(record)
            elif mode == EvaluationMode.MODULAR:
                draft, calls = await self._modular_once(record)
            else:
                raise ValueError(f"unsupported evaluation mode: {mode}")

            progress = progress_score(draft, expected_ids)
            validity = validity_score(draft.validity_checks)
            reason = derive_reason_code(
                progress=progress,
                progress_threshold=record.progress_threshold,
                alignment_level=draft.alignment_level,
                checks=draft.validity_checks,
                review_required=draft.review_required,
                review_reason_code=draft.review_reason_code,
                warning_required=draft.warning_required,
                warning_reason_code=draft.warning_reason_code,
            )
            runs.append(
                DraftRun(
                    repeat_index=repeat_index,
                    draft=draft,
                    progress_score=progress,
                    alignment_score=alignment_score(draft.alignment_level),
                    validity_score=validity,
                    reason_code=reason,
                    evidence_coverage=evidence_coverage(draft, expected_ids),
                    model_calls=calls,
                )
            )

        selected, agreement = majority_runs(runs, record.progress_threshold)
        progress = sum(item.progress_score for item in selected) / len(selected)
        alignment_level = selected[0].draft.alignment_level
        checks = majority_validity_checks(selected)
        validity = validity_score(checks)
        review_required = selected[0].draft.review_required or checks.observation == 0
        warning_required = selected[0].draft.warning_required
        coverage = sum(item.evidence_coverage for item in selected) / len(selected)
        confidence = agreement * coverage
        reason = derive_reason_code(
            progress=progress,
            progress_threshold=record.progress_threshold,
            alignment_level=alignment_level,
            checks=checks,
            review_required=review_required,
            review_reason_code=selected[0].draft.review_reason_code,
            warning_required=warning_required,
            warning_reason_code=selected[0].draft.warning_reason_code,
        )
        verdict, next_action = map_verdict(
            confidence=confidence,
            validity=validity,
            alignment_level=alignment_level,
            progress=progress,
            progress_threshold=record.progress_threshold,
            confidence_threshold=self.config.confidence_threshold,
            review_required=review_required or checks.observation == 0,
            warning_required=warning_required,
            hard_failure=(
                checks.schema_check == 0
                or checks.precondition == 0
                or checks.execution == 0
            ),
            observation_missing=checks.observation == 0,
            confidence_routes_to_review=self.config.confidence_routes_to_review,
        )

        all_calls = [call for run in runs for call in run.model_calls]
        return JudgeResult(
            input_fingerprint=self._input_fingerprint(record),
            run_id=record.run_id,
            step_id=record.step_id,
            mode=mode,
            progress_score=progress,
            progress_criteria=selected[0].draft.progress_criteria,
            alignment_level=alignment_level,
            alignment_score=alignment_score(alignment_level),
            validity_checks=checks,
            validity_score=validity,
            review_required=review_required,
            warning_required=warning_required,
            agreement=agreement,
            evidence_coverage=coverage,
            confidence=confidence,
            confidence_review_recommended=confidence < self.config.confidence_threshold,
            reason_code=reason,
            verdict=verdict,
            next_action=next_action,
            directive=self._directive(next_action, record.step_id),
            evidence=merge_evidence(selected),
            raw_runs=runs,
            stats=EvaluationStats(
                duration_seconds=time.perf_counter() - started,
                model_calls=len(all_calls),
                request_attempts=sum(call.attempts for call in all_calls),
                input_tokens=sum(call.usage.input_tokens for call in all_calls),
                output_tokens=sum(call.usage.output_tokens for call in all_calls),
            ),
        )

    async def evaluate_request(
        self,
        request: EvaluationRequest | Mapping[str, Any],
    ) -> EvaluationResponse:
        received_at = utc_now()
        request_id = self._request_id(request)
        try:
            validated = (
                request
                if isinstance(request, EvaluationRequest)
                else EvaluationRequest.model_validate(request)
            )
        except ValidationError as exc:
            return self._error_response(
                request_id=request_id,
                received_at=received_at,
                code=EvaluationErrorCode.INVALID_REQUEST,
                message="Evaluation request failed schema validation",
                retryable=False,
                details=exc.errors(include_url=False, include_input=False),
            )

        try:
            result = await self.evaluate(validated.input, validated.mode)
        except asyncio.TimeoutError:
            return self._error_response(
                request_id=validated.request_id,
                received_at=received_at,
                code=EvaluationErrorCode.MODEL_TIMEOUT,
                message="Model evaluation timed out",
                retryable=True,
                metadata=validated.metadata,
            )
        except (ValidationError, ValueError, json.JSONDecodeError) as exc:
            return self._error_response(
                request_id=validated.request_id,
                received_at=received_at,
                code=EvaluationErrorCode.MODEL_RESPONSE_INVALID,
                message=str(exc) or "Model returned an invalid structured response",
                retryable=True,
                metadata=validated.metadata,
            )
        except RuntimeError as exc:
            return self._error_response(
                request_id=validated.request_id,
                received_at=received_at,
                code=EvaluationErrorCode.MODEL_FAILURE,
                message=str(exc) or "Model evaluation failed",
                retryable=True,
                metadata=validated.metadata,
            )
        except Exception as exc:
            return self._error_response(
                request_id=validated.request_id,
                received_at=received_at,
                code=EvaluationErrorCode.INTERNAL_ERROR,
                message=str(exc) or type(exc).__name__,
                retryable=False,
                metadata=validated.metadata,
            )

        return EvaluationResponse(
            request_id=validated.request_id,
            status=EvaluationStatus.SUCCEEDED,
            received_at=received_at,
            completed_at=utc_now(),
            metadata=validated.metadata,
            result=result,
        )

    async def evaluate_json(self, payload: str | bytes) -> str:
        received_at = utc_now()
        try:
            request = json.loads(payload)
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            response = self._error_response(
                request_id=new_request_id(),
                received_at=received_at,
                code=EvaluationErrorCode.INVALID_REQUEST,
                message="Request body must be valid UTF-8 JSON",
                retryable=False,
                details=[{"message": str(exc)}],
            )
        else:
            if not isinstance(request, Mapping):
                response = self._error_response(
                    request_id=new_request_id(),
                    received_at=received_at,
                    code=EvaluationErrorCode.INVALID_REQUEST,
                    message="Request JSON root must be an object",
                    retryable=False,
                )
            else:
                response = await self.evaluate_request(request)
        return response.model_dump_json(by_alias=True)

    @staticmethod
    def _input_fingerprint(record: JudgeInput) -> str:
        canonical = json.dumps(
            record.model_dump(mode="json", exclude_none=True),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    @staticmethod
    def _request_id(request: EvaluationRequest | Mapping[str, Any]) -> str:
        if isinstance(request, EvaluationRequest):
            return request.request_id
        value = request.get("request_id")
        return value if isinstance(value, str) and value.strip() else new_request_id()

    @staticmethod
    def _error_response(
        *,
        request_id: str,
        received_at: datetime,
        code: EvaluationErrorCode,
        message: str,
        retryable: bool,
        details: list[dict[str, Any]] | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> EvaluationResponse:
        return EvaluationResponse(
            request_id=request_id,
            status=EvaluationStatus.FAILED,
            received_at=received_at,
            completed_at=utc_now(),
            metadata=metadata or {},
            error=EvaluationError(
                code=code,
                message=message,
                retryable=retryable,
                details=details or [],
            ),
        )

    @staticmethod
    def _directive(action: NextAction, step_id: str) -> DecisionDirective:
        definitions = {
            NextAction.CONTINUE: (True, False, None, "Advance to the next planned step."),
            NextAction.CONTINUE_WITH_LOG: (
                True,
                False,
                None,
                "Advance and retain the warning in the execution log.",
            ),
            NextAction.RETRY_STEP: (
                False,
                False,
                step_id,
                "Retry the current step with adjusted execution parameters.",
            ),
            NextAction.REPLAN: (
                False,
                False,
                step_id,
                "Replan from the current step before executing another action.",
            ),
            NextAction.REPAIR_EXECUTION: (
                False,
                False,
                step_id,
                "Repair the failed execution or unmet precondition, then retry.",
            ),
            NextAction.HUMAN_REVIEW: (
                False,
                True,
                step_id,
                "Pause automatic execution and request human review.",
            ),
        }
        advance, human, target, instruction = definitions[action]
        return DecisionDirective(
            action=action,
            advance_plan=advance,
            requires_human_review=human,
            target_step_id=target,
            instruction=instruction,
        )

    async def _joint_once(self, record: JudgeInput) -> tuple[JudgeDraft, list]:
        system, user = joint_prompt(record)
        response = await self.client.complete_json(
            role="joint",
            system=system,
            user=user,
        )
        return JudgeDraft.model_validate(response.payload), [response.record]

    async def _modular_once(self, record: JudgeInput) -> tuple[JudgeDraft, list]:
        progress_call = self._call("progress", *progress_prompt(record))
        alignment_call = self._call("alignment", *alignment_prompt(record))
        validity_call = self._call("validity", *validity_prompt(record))
        progress_response, alignment_response, validity_response = await asyncio.gather(
            progress_call,
            alignment_call,
            validity_call,
        )

        progress = ProgressAssessment.model_validate(progress_response.payload)
        alignment = AlignmentAssessment.model_validate(alignment_response.payload)
        validity = ValidityAssessment.model_validate(validity_response.payload)
        draft = JudgeDraft(
            progress_criteria=progress.progress_criteria,
            alignment_level=alignment.alignment_level,
            alignment_evidence=alignment.alignment_evidence,
            validity_checks=validity.validity_checks,
            validity_evidence=validity.validity_evidence,
            review_required=validity.review_required,
            review_reason_code=validity.review_reason_code,
            warning_required=alignment.warning_required,
            warning_reason_code=alignment.warning_reason_code,
        )
        return draft, [
            progress_response.record,
            alignment_response.record,
            validity_response.record,
        ]

    async def _call(self, role: str, system: str, user: str) -> LLMResponse:
        return await self.client.complete_json(role=role, system=system, user=user)
