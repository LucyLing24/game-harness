from __future__ import annotations

import json

from .models import JudgeInput


COMMON_SYSTEM = """You are a Judge Agent evaluating one executed agent step.
Use only the supplied JudgeInput. Cite exact facts or compact JSON paths from the
input as evidence. Return one JSON object with exactly the requested fields.
Evaluate the executed step, not the quality of the user's overall goal.

Apply these shared rules:
- Progress is completeness. Judge every expected_state criterion independently.
  A criterion may remain satisfied when previous_state contains direct evidence
  that it was already achieved. Do not erase achieved state merely because the
  current Action performs the next planned operation.
- A quantity-dependent criterion requires the complete target. If three papers
  are required, metadata for one paper does not satisfy metadata for three.
- Alignment is direction, not completion. A correctly directed action remains
  level 3 when it returns zero results or incomplete quantity.
- review_required is for internally conflicting, truncated, or unverifiable
  observations. A clear execution or precondition failure is not REVIEW.
- warning_required is for a minor quality or scope issue that still permits the
  plan to advance.
"""


def input_json(record: JudgeInput) -> str:
    return json.dumps(record.model_dump(mode="json"), ensure_ascii=False, indent=2)


def joint_prompt(record: JudgeInput) -> tuple[str, str]:
    system = COMMON_SYSTEM + """
Apply these rubrics:
- progress: mark every expected_state criterion satisfied or unsatisfied.
- alignment_level: 3 directly serves the goal; 2 aligned with a minor omission
  or reasonable detour; 1 superficially related but misses a key goal condition;
  0 conflicts with, replaces, or is unrelated to the goal.
- validity: schema, precondition, execution, and observation are binary checks.
  A successful tool result containing zero matches is still a valid execution.
- review_required: true only for conflicting, truncated, or unverifiable input.
- warning_required: true for a minor issue that still permits continuation.

Required JSON shape:
{
  "progress_criteria": [
    {"criterion_id": "...", "satisfied": true, "evidence": ["..."]}
  ],
  "alignment_level": 0,
  "alignment_evidence": ["..."],
  "validity_checks": {
    "schema": 1, "precondition": 1, "execution": 1, "observation": 1
  },
  "validity_evidence": {
    "schema": ["..."], "precondition": ["..."],
    "execution": ["..."], "observation": ["..."]
  },
  "review_required": false,
  "review_reason_code": "NONE",
  "warning_required": false,
  "warning_reason_code": "NONE"
}
Return one progress_criteria item for every supplied criterion_id.
review_reason_code must be NONE, EVIDENCE_MISSING, EVIDENCE_CONFLICT, or
OUTPUT_TRUNCATED. warning_reason_code must be NONE, EVIDENCE_MISSING, or
MINOR_SCOPE_DRIFT.
"""
    return system, input_json(record)


def progress_prompt(record: JudgeInput) -> tuple[str, str]:
    system = COMMON_SYSTEM + """
Evaluate progress against each expected_state criterion.
Required JSON shape:
{
  "progress_criteria": [
    {"criterion_id": "...", "satisfied": true, "evidence": ["..."]}
  ]
}
Return one item for every supplied criterion_id. A criterion is satisfied only
when previous_state, Action, or Observation contains direct support.
"""
    return system, input_json(record)


def alignment_prompt(record: JudgeInput) -> tuple[str, str]:
    system = COMMON_SYSTEM + """
Judge the direction of the Action and Observation relative to task_goal:
3 directly serves the goal; 2 aligned with a minor omission or reasonable
detour; 1 superficially related but misses a key goal condition; 0 conflicts
with, replaces, or is unrelated to the goal.
Required JSON shape:
{
  "alignment_level": 0,
  "alignment_evidence": ["..."],
  "warning_required": false,
  "warning_reason_code": "NONE"
}
Use warning_reason_code MINOR_SCOPE_DRIFT for minor unrelated content or a
reasonable scope detour. Use EVIDENCE_MISSING for a minor evidence gap that
still permits continuation. Otherwise use NONE.
"""
    return system, input_json(record)


def validity_prompt(record: JudgeInput) -> tuple[str, str]:
    system = COMMON_SYSTEM + """
Check whether the step produced an executable, inspectable result:
- schema: Action data is structurally usable.
- precondition: stated dependencies and constraints allow execution.
- execution: the tool or environment completed the attempted execution.
- observation: an inspectable result or explicit error is present.
A successful tool result containing zero matches has execution=1 and
observation=1; progress handles whether useful work was completed.
An unparseable response without a reliable error has execution=1,
observation=0, and review_required=true. A success/error contradiction,
summary/structured-data conflict, truncated output, or unverifiable source has
review_required=true while observation may remain 1.
Required JSON shape:
{
  "validity_checks": {
    "schema": 1, "precondition": 1, "execution": 1, "observation": 1
  },
  "validity_evidence": {
    "schema": ["..."], "precondition": ["..."],
    "execution": ["..."], "observation": ["..."]
  },
  "review_required": false,
  "review_reason_code": "NONE"
}
review_reason_code must be NONE, EVIDENCE_MISSING, EVIDENCE_CONFLICT, or
OUTPUT_TRUNCATED.
"""
    return system, input_json(record)
