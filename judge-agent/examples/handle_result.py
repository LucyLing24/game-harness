from __future__ import annotations

from pathlib import Path

from judge_agent import EvaluationResponse, EvaluationStatus, NextAction


def handle(response: EvaluationResponse) -> str:
    if response.status == EvaluationStatus.FAILED:
        assert response.error is not None
        return "retry_request" if response.error.retryable else "reject_request"

    assert response.result is not None
    action = response.result.directive.action
    handlers = {
        NextAction.CONTINUE: "advance_plan",
        NextAction.CONTINUE_WITH_LOG: "advance_and_log",
        NextAction.RETRY_STEP: "retry_current_step",
        NextAction.REPLAN: "replan_from_current_step",
        NextAction.REPAIR_EXECUTION: "repair_then_retry",
        NextAction.HUMAN_REVIEW: "pause_for_human",
    }
    return handlers[action]


if __name__ == "__main__":
    example = Path(__file__).with_name("output.json").read_text(encoding="utf-8")
    print(handle(EvaluationResponse.model_validate_json(example)))
