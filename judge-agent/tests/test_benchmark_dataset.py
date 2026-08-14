from __future__ import annotations

from collections import Counter
from pathlib import Path

from judge_agent.benchmark import load_cases, validate_dataset


def test_v2_dataset_has_reviewed_frozen_labels() -> None:
    path = Path(__file__).resolve().parents[1] / "data" / "cases.jsonl"
    cases = load_cases(path)
    summary = validate_dataset(cases)
    verdicts = Counter(case.expected.verdict.value for case in cases)

    assert summary["case_count"] == 30
    assert verdicts == {
        "PASS": 5,
        "WARN": 5,
        "HOLD": 5,
        "DEVIATE": 5,
        "BLOCK": 4,
        "REVIEW": 6,
    }
    assert summary["all_labels_have_rationale"] is True
