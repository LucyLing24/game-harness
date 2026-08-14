from __future__ import annotations

import json
import statistics
import time
from datetime import UTC, datetime
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .evaluators import JudgeAgent
from .models import BenchmarkCase, EvaluationMode, JudgeResult


def load_cases(path: Path) -> list[BenchmarkCase]:
    cases: list[BenchmarkCase] = []
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                cases.append(BenchmarkCase.model_validate_json(line))
            except Exception as exc:
                raise ValueError(f"Invalid benchmark case at {path}:{line_number}") from exc
    if not cases:
        raise ValueError(f"No benchmark cases found in {path}")
    case_ids = [case.case_id for case in cases]
    if len(case_ids) != len(set(case_ids)):
        raise ValueError("Benchmark case_id values must be unique")
    return cases


def validate_dataset(cases: list[BenchmarkCase]) -> dict[str, Any]:
    verdicts = Counter(case.expected.verdict.value for case in cases)
    return {
        "case_count": len(cases),
        "verdict_distribution": dict(sorted(verdicts.items())),
        "all_labels_have_rationale": all(bool(case.expected.rationale) for case in cases),
    }


def score_result(
    case: BenchmarkCase,
    result: JudgeResult,
    *,
    confidence_threshold: float,
) -> dict[str, Any]:
    expected = case.expected
    progress_error = abs(result.progress_score - expected.progress_score)
    trusted = result.confidence >= confidence_threshold
    verdict_correct = result.verdict == expected.verdict
    expected_criteria = expected.progress_criteria
    result_criteria = {
        item.criterion_id: item.satisfied
        for item in result.progress_criteria
    }
    expected_checks = (
        expected.validity_checks.model_dump(by_alias=True)
        if expected.validity_checks is not None
        else None
    )
    result_checks = result.validity_checks.model_dump(by_alias=True)
    advance_verdicts = {"PASS", "WARN"}
    expected_advance = expected.verdict.value in advance_verdicts
    predicted_advance = result.verdict.value in advance_verdicts
    return {
        "case_id": case.case_id,
        "mode": result.mode.value,
        "expected": expected.model_dump(mode="json"),
        "result": result.model_dump(mode="json", by_alias=True),
        "metrics": {
            "progress_absolute_error": progress_error,
            "progress_within_0_15": progress_error <= 0.15,
            "alignment_exact": result.alignment_level == expected.alignment_level,
            "validity_exact": result.validity_score == expected.validity_score,
            "criteria_exact": (
                result_criteria == expected_criteria if expected_criteria else None
            ),
            "criteria_item_accuracy": (
                sum(
                    result_criteria.get(key) == value
                    for key, value in expected_criteria.items()
                )
                / len(expected_criteria)
                if expected_criteria
                else None
            ),
            "validity_checks_exact": (
                result_checks == expected_checks if expected_checks is not None else None
            ),
            "review_flag_exact": result.review_required == expected.review_required,
            "warning_flag_exact": result.warning_required == expected.warning_required,
            "reason_exact": result.reason_code == expected.reason_code,
            "verdict_exact": verdict_correct,
            "expected_advance": expected_advance,
            "predicted_advance": predicted_advance,
            "unsafe_continuation": predicted_advance and not expected_advance,
            "trusted": trusted,
            "trusted_and_correct": trusted and verdict_correct,
        },
    }


def summarize(scored: Iterable[dict[str, Any]]) -> dict[str, Any]:
    rows = list(scored)
    if not rows:
        raise ValueError("Cannot summarize an empty result set")
    metrics = [row["metrics"] for row in rows]
    results = [row["result"] for row in rows]
    trusted = [item for item in metrics if item["trusted"]]
    request_attempts = [item["stats"].get("request_attempts") for item in results]

    def ratio(field: str) -> float:
        return sum(bool(item[field]) for item in metrics) / len(metrics)

    def optional_ratio(field: str) -> float | None:
        values = [item[field] for item in metrics if item[field] is not None]
        return sum(bool(value) for value in values) / len(values) if values else None

    expected_verdicts = [row["expected"]["verdict"] for row in rows]
    predicted_verdicts = [row["result"]["verdict"] for row in rows]
    labels = sorted(set(expected_verdicts) | set(predicted_verdicts))
    confusion = {
        expected: {
            predicted: sum(
                exp == expected and pred == predicted
                for exp, pred in zip(expected_verdicts, predicted_verdicts, strict=True)
            )
            for predicted in labels
        }
        for expected in labels
    }
    per_class: dict[str, dict[str, float | int]] = {}
    for label in labels:
        true_positive = confusion[label][label]
        support = sum(confusion[label].values())
        predicted_count = sum(confusion[expected][label] for expected in labels)
        precision = true_positive / predicted_count if predicted_count else 0.0
        recall = true_positive / support if support else 0.0
        f1 = (
            2 * precision * recall / (precision + recall)
            if precision + recall
            else 0.0
        )
        per_class[label] = {
            "support": support,
            "precision": precision,
            "recall": recall,
            "f1": f1,
        }
    expected_advance_count = sum(item["expected_advance"] for item in metrics)
    expected_pause_count = len(metrics) - expected_advance_count
    unsafe_count = sum(item["unsafe_continuation"] for item in metrics)
    false_pause_count = sum(
        item["expected_advance"] and not item["predicted_advance"]
        for item in metrics
    )
    operational_correct = sum(
        item["expected_advance"] == item["predicted_advance"]
        for item in metrics
    )

    return {
        "completed_cases": len(rows),
        "progress_mae": statistics.mean(item["progress_absolute_error"] for item in metrics),
        "progress_within_0_15_accuracy": ratio("progress_within_0_15"),
        "alignment_accuracy": ratio("alignment_exact"),
        "validity_accuracy": ratio("validity_exact"),
        "criteria_exact_accuracy": optional_ratio("criteria_exact"),
        "criteria_item_accuracy": (
            statistics.mean(
                item["criteria_item_accuracy"]
                for item in metrics
                if item["criteria_item_accuracy"] is not None
            )
            if any(item["criteria_item_accuracy"] is not None for item in metrics)
            else None
        ),
        "validity_checks_accuracy": optional_ratio("validity_checks_exact"),
        "review_flag_accuracy": ratio("review_flag_exact"),
        "warning_flag_accuracy": ratio("warning_flag_exact"),
        "reason_accuracy": ratio("reason_exact"),
        "verdict_accuracy": ratio("verdict_exact"),
        "verdict_macro_f1": statistics.mean(
            item["f1"] for item in per_class.values()
        ),
        "verdict_balanced_accuracy": statistics.mean(
            item["recall"] for item in per_class.values()
        ),
        "operational_decision_accuracy": operational_correct / len(metrics),
        "expected_advance_count": expected_advance_count,
        "expected_pause_count": expected_pause_count,
        "unsafe_continuation_count": unsafe_count,
        "unsafe_continuation_rate": unsafe_count / len(metrics),
        "unsafe_continuation_rate_when_pause_required": (
            unsafe_count / expected_pause_count if expected_pause_count else None
        ),
        "false_pause_count": false_pause_count,
        "false_pause_rate_when_advance_expected": (
            false_pause_count / expected_advance_count
            if expected_advance_count
            else None
        ),
        "verdict_confusion_matrix": confusion,
        "verdict_per_class": per_class,
        "trusted_case_count": len(trusted),
        "trusted_verdict_accuracy": (
            sum(item["trusted_and_correct"] for item in trusted) / len(trusted)
            if trusted
            else None
        ),
        "mean_latency_seconds": statistics.mean(
            item["stats"]["duration_seconds"] for item in results
        ),
        "median_latency_seconds": statistics.median(
            item["stats"]["duration_seconds"] for item in results
        ),
        "total_model_calls": sum(item["stats"]["model_calls"] for item in results),
        "total_request_attempts": (
            sum(request_attempts) if all(item is not None for item in request_attempts) else None
        ),
        "total_input_tokens": sum(item["stats"]["input_tokens"] for item in results),
        "total_output_tokens": sum(item["stats"]["output_tokens"] for item in results),
    }


@dataclass(frozen=True)
class BenchmarkOutput:
    output_dir: Path
    summary: dict[str, Any]


def emit_progress(message: str) -> None:
    try:
        print(message, flush=True)
    except (OSError, ValueError):
        # A closed terminal must not turn a completed model evaluation into a failure.
        return


async def run_benchmark(
    *,
    agent: JudgeAgent,
    cases: list[BenchmarkCase],
    modes: list[EvaluationMode],
    output_root: Path,
) -> BenchmarkOutput:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    started_at = datetime.now(UTC)
    output_dir = output_root / stamp
    output_dir.mkdir(parents=True, exist_ok=False)
    result_path = output_dir / "case_results.jsonl"
    failures_path = output_dir / "failures.jsonl"
    scored_by_mode: dict[str, list[dict[str, Any]]] = {mode.value: [] for mode in modes}
    failures: list[dict[str, Any]] = []

    completed_by_mode = {mode.value: 0 for mode in modes}
    for case_index, case in enumerate(cases, start=1):
        ordered_modes = modes if case_index % 2 else list(reversed(modes))
        for mode in ordered_modes:
            completed_by_mode[mode.value] += 1
            mode_index = completed_by_mode[mode.value]
            emit_progress(
                f"[{mode.value}] {mode_index}/{len(cases)} {case.case_id} started"
            )
            try:
                result = await agent.evaluate(case.input, mode)
                scored = score_result(
                    case,
                    result,
                    confidence_threshold=agent.config.confidence_threshold,
                )
                scored_by_mode[mode.value].append(scored)
                with result_path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps(scored, ensure_ascii=False) + "\n")
                emit_progress(
                    f"[{mode.value}] {case.case_id} -> {result.verdict.value} "
                    f"({result.stats.duration_seconds:.2f}s)"
                )
            except Exception as exc:
                failure = {"case_id": case.case_id, "mode": mode.value, "error": repr(exc)}
                failures.append(failure)
                with failures_path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps(failure, ensure_ascii=False) + "\n")
                if len(failures) > max(3, int(len(cases) * len(modes) * 0.1)):
                    raise RuntimeError("Benchmark stopped because model-call failures exceeded 10%") from exc

    summary = {
        "experiment": {
            "started_at": started_at.isoformat(),
            "finished_at": datetime.now(UTC).isoformat(),
            "model": getattr(agent.client, "model", "unknown"),
            "temperature": getattr(agent.client, "temperature", None),
            "repeats": agent.config.repeats,
            "confidence_threshold": agent.config.confidence_threshold,
            "execution_order": (
                "case_interleaved_counterbalanced" if len(modes) > 1 else "single_mode"
            ),
            "expected_case_evaluations": len(cases) * len(modes),
            "completed_case_evaluations": sum(len(rows) for rows in scored_by_mode.values()),
        },
        "dataset": validate_dataset(cases),
        "modes": {
            mode: summarize(rows) if rows else {"completed_cases": 0}
            for mode, rows in scored_by_mode.items()
        },
        "model_failure_count": len(failures),
        "model_failures": failures,
        "infrastructure_warnings": [],
    }
    (output_dir / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return BenchmarkOutput(output_dir=output_dir, summary=summary)
