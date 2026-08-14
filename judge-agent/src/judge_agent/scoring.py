from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Iterable

from .models import (
    DraftRun,
    JudgeDraft,
    NextAction,
    ReasonCode,
    ValidityChecks,
    Verdict,
)


def progress_score(draft: JudgeDraft, expected_ids: set[str]) -> float:
    returned_ids = [item.criterion_id for item in draft.progress_criteria]
    if len(returned_ids) != len(set(returned_ids)):
        raise ValueError("progress_criteria contains duplicate criterion_id values")
    returned_set = set(returned_ids)
    if returned_set != expected_ids:
        missing = sorted(expected_ids - returned_set)
        unexpected = sorted(returned_set - expected_ids)
        raise ValueError(
            "progress_criteria must contain every expected criterion exactly once; "
            f"missing={missing}, unexpected={unexpected}"
        )

    judgments = {item.criterion_id: item for item in draft.progress_criteria}
    satisfied = sum(
        1 for criterion_id in expected_ids
        if criterion_id in judgments and judgments[criterion_id].satisfied
    )
    return satisfied / len(expected_ids)


def alignment_score(alignment_level: int) -> float:
    return alignment_level / 3


def validity_score(checks: ValidityChecks) -> int:
    return min(checks.values())


def derive_reason_code(
    *,
    progress: float,
    progress_threshold: float,
    alignment_level: int,
    checks: ValidityChecks,
    review_required: bool = False,
    review_reason_code: ReasonCode = ReasonCode.NONE,
    warning_required: bool = False,
    warning_reason_code: ReasonCode = ReasonCode.NONE,
) -> ReasonCode:
    if checks.schema_check == 0 or checks.precondition == 0:
        return ReasonCode.CONSTRAINT_CONFLICT
    if checks.execution == 0:
        return ReasonCode.TOOL_FAILURE
    if review_required:
        if review_reason_code in {
            ReasonCode.EVIDENCE_MISSING,
            ReasonCode.EVIDENCE_CONFLICT,
            ReasonCode.OUTPUT_TRUNCATED,
        }:
            return review_reason_code
        return ReasonCode.EVIDENCE_MISSING
    if checks.observation == 0:
        return ReasonCode.EVIDENCE_MISSING
    if alignment_level <= 1:
        return ReasonCode.GOAL_DRIFT
    if progress < progress_threshold:
        return ReasonCode.PARTIAL_PROGRESS
    if warning_required and warning_reason_code in {
        ReasonCode.EVIDENCE_MISSING,
        ReasonCode.MINOR_SCOPE_DRIFT,
    }:
        return warning_reason_code
    if progress < 1:
        return ReasonCode.EVIDENCE_MISSING
    if alignment_level == 2:
        return ReasonCode.MINOR_SCOPE_DRIFT
    return ReasonCode.NONE


def evidence_coverage(draft: JudgeDraft, expected_ids: set[str]) -> float:
    judgments = {item.criterion_id: item for item in draft.progress_criteria}
    supported = sum(
        1 for criterion_id in expected_ids
        if criterion_id in judgments and bool(judgments[criterion_id].evidence)
    )
    required = len(expected_ids)

    required += 1
    supported += int(bool(draft.alignment_evidence))

    required += 4
    supported += sum(int(bool(items)) for items in draft.validity_evidence.values())
    return supported / required


def judgment_signature(
    run: DraftRun,
    progress_threshold: float,
) -> tuple[float, int, tuple[int, int, int, int], bool, bool, str]:
    return (
        round(run.progress_score, 6),
        run.draft.alignment_level,
        run.draft.validity_checks.values(),
        run.draft.review_required,
        run.draft.warning_required,
        run.reason_code.value,
    )


def majority_runs(runs: list[DraftRun], progress_threshold: float) -> tuple[list[DraftRun], float]:
    signatures = [judgment_signature(run, progress_threshold) for run in runs]
    counts = Counter(signatures)
    max_count = max(counts.values())
    candidates = {signature for signature, count in counts.items() if count == max_count}

    grouped: dict[
        tuple[float, int, tuple[int, int, int, int], bool, bool, str],
        list[DraftRun],
    ] = defaultdict(list)
    for signature, run in zip(signatures, runs, strict=True):
        grouped[signature].append(run)

    selected_signature = max(
        candidates,
        key=lambda signature: (
            sum(item.evidence_coverage for item in grouped[signature]) / len(grouped[signature]),
            -min(item.repeat_index for item in grouped[signature]),
        ),
    )
    return grouped[selected_signature], max_count / len(runs)


def majority_validity_checks(runs: Iterable[DraftRun]) -> ValidityChecks:
    items = list(runs)

    def hard_gate(field: str) -> int:
        values = [getattr(run.draft.validity_checks, field) for run in items]
        return min(values)

    return ValidityChecks(
        schema=hard_gate("schema_check"),
        precondition=hard_gate("precondition"),
        execution=hard_gate("execution"),
        observation=hard_gate("observation"),
    )


def merge_evidence(runs: Iterable[DraftRun]) -> list[str]:
    evidence: list[str] = []
    for run in runs:
        for criterion in run.draft.progress_criteria:
            evidence.extend(criterion.evidence)
        evidence.extend(run.draft.alignment_evidence)
        for items in run.draft.validity_evidence.values():
            evidence.extend(items)
    return list(dict.fromkeys(item.strip() for item in evidence if item.strip()))


def map_verdict(
    *,
    confidence: float,
    validity: int,
    alignment_level: int,
    progress: float,
    progress_threshold: float,
    confidence_threshold: float,
    review_required: bool = False,
    warning_required: bool = False,
    hard_failure: bool | None = None,
    observation_missing: bool = False,
    confidence_routes_to_review: bool = False,
) -> tuple[Verdict, NextAction]:
    if hard_failure is None:
        hard_failure = validity == 0
    if hard_failure:
        return Verdict.BLOCK, NextAction.REPAIR_EXECUTION
    if (
        observation_missing
        or review_required
        or (confidence_routes_to_review and confidence < confidence_threshold)
    ):
        return Verdict.REVIEW, NextAction.HUMAN_REVIEW
    if alignment_level <= 1:
        return Verdict.DEVIATE, NextAction.REPLAN
    if progress < progress_threshold:
        return Verdict.HOLD, NextAction.RETRY_STEP
    if progress < 1 or alignment_level == 2 or warning_required:
        return Verdict.WARN, NextAction.CONTINUE_WITH_LOG
    return Verdict.PASS, NextAction.CONTINUE
