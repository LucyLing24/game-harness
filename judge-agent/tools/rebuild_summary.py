from __future__ import annotations

import argparse
import json
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path

from dotenv import dotenv_values

from judge_agent.benchmark import load_cases, summarize, validate_dataset


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


def unique_results(rows: list[dict]) -> list[dict]:
    unique: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for row in rows:
        key = (row["case_id"], row["mode"])
        if key not in seen:
            unique.append(row)
            seen.add(key)
    return unique


def classify_failures(
    rows: list[dict],
    failures: list[dict],
) -> tuple[list[dict], list[dict]]:
    completed_keys = {(row["case_id"], row["mode"]) for row in rows}
    infrastructure_warnings = [
        item for item in failures
        if (item["case_id"], item["mode"]) in completed_keys
    ]
    model_failures = [
        item for item in failures
        if (item["case_id"], item["mode"]) not in completed_keys
    ]
    return infrastructure_warnings, model_failures


def main() -> None:
    parser = argparse.ArgumentParser(description="Merge resumed results and rebuild summary")
    parser.add_argument("--target", required=True, type=Path)
    parser.add_argument("--append-from", action="append", default=[], type=Path)
    args = parser.parse_args()

    project = Path(__file__).resolve().parents[1]
    target_results = args.target / "case_results.jsonl"
    rows = unique_results(read_jsonl(target_results))
    seen = {(row["case_id"], row["mode"]) for row in rows}

    for source_dir in args.append_from:
        for row in read_jsonl(source_dir / "case_results.jsonl"):
            key = (row["case_id"], row["mode"])
            if key not in seen:
                rows.append(row)
                seen.add(key)

    if not rows:
        raise RuntimeError(f"No completed results found in {target_results}")

    mode_order = {"joint": 0, "modular": 1}
    rows.sort(key=lambda row: (mode_order.get(row["mode"], 99), row["case_id"]))
    target_results.write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
        encoding="utf-8",
    )

    by_mode: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        by_mode[row["mode"]].append(row)

    cases = load_cases(project / "data" / "cases_v2.jsonl")
    manifest = json.loads(
        (project / "data" / "dataset_manifest_v2.json").read_text(encoding="utf-8")
    )
    failures = read_jsonl(args.target / "failures.jsonl")
    infrastructure_warnings, model_failures = classify_failures(rows, failures)
    config = dotenv_values(project / ".env")
    model = rows[0]["result"]["raw_runs"][0]["model_calls"][0]["model"]
    previous_summary_path = args.target / "summary.json"
    previous_summary = (
        json.loads(previous_summary_path.read_text(encoding="utf-8"))
        if previous_summary_path.exists()
        else {}
    )
    previous_experiment = previous_summary.get("experiment", {})
    repeats = max(len(row["result"]["raw_runs"]) for row in rows)
    confidence_threshold = previous_experiment.get("confidence_threshold", 2 / 3)
    temperature = previous_experiment.get(
        "temperature",
        float(config.get("JUDGE_TEMPERATURE", "0.2")),
    )
    summary = {
        "experiment": {
            "finished_at": datetime.now(UTC).isoformat(),
            "model": model,
            "temperature": temperature,
            "repeats": repeats,
            "confidence_threshold": confidence_threshold,
            "resumed_from": [str(path) for path in args.append_from],
            "expected_case_evaluations": len(cases) * len(by_mode),
            "completed_case_evaluations": len(rows),
        },
        "dataset": {
            **validate_dataset(cases),
            "sha256": manifest["sha256"],
            "status": manifest["status"],
            "label_review": manifest.get("label_review"),
        },
        "modes": {mode: summarize(items) for mode, items in sorted(by_mode.items())},
        "model_failure_count": len(model_failures),
        "model_failures": model_failures,
        "infrastructure_warnings": infrastructure_warnings,
    }
    (args.target / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print("merged_rows=", len(rows))
    print("mode_counts=", {mode: len(items) for mode, items in by_mode.items()})
    print("summary=", args.target / "summary.json")


if __name__ == "__main__":
    main()
