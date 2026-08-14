from __future__ import annotations

import asyncio
import json
from pathlib import Path

from judge_agent.benchmark import load_cases, run_benchmark
from judge_agent.evaluators import JudgeAgent, JudgeConfig
from judge_agent.models import EvaluationMode

from conftest import QueueClient, full_joint_payload


def payload_for_case(case, *, level: int = 3) -> dict:
    payload = full_joint_payload(level=level)
    for judgment, criterion in zip(
        payload["progress_criteria"],
        case.input.expected_state,
        strict=True,
    ):
        judgment["criterion_id"] = criterion.criterion_id
    return payload


def test_benchmark_writes_case_results_and_summary(tmp_path) -> None:
    project_dataset = Path(__file__).resolve().parents[1] / "data" / "cases.jsonl"
    cases = load_cases(project_dataset)[:2]
    payloads = [
        payload_for_case(case)
        for case in cases
        for _ in range(3)
    ]
    client = QueueClient({"joint": payloads})

    output = asyncio.run(
        run_benchmark(
            agent=JudgeAgent(client),
            cases=cases,
            modes=[EvaluationMode.JOINT],
            output_root=tmp_path,
        )
    )

    assert (output.output_dir / "case_results.jsonl").exists()
    assert (output.output_dir / "summary.json").exists()
    assert output.summary["modes"]["joint"]["completed_cases"] == 2
    assert output.summary["modes"]["joint"]["total_model_calls"] == 6
    assert output.summary["modes"]["joint"]["total_request_attempts"] == 6


def test_benchmark_uses_agent_confidence_threshold(tmp_path) -> None:
    project_dataset = Path(__file__).resolve().parents[1] / "data" / "cases.jsonl"
    case = load_cases(project_dataset)[:1]
    payloads = [
        payload_for_case(case[0], level=3),
        payload_for_case(case[0], level=3),
        payload_for_case(case[0], level=1),
    ]
    agent = JudgeAgent(
        QueueClient({"joint": payloads}),
        JudgeConfig(confidence_threshold=0.8),
    )

    output = asyncio.run(
        run_benchmark(
            agent=agent,
            cases=case,
            modes=[EvaluationMode.JOINT],
            output_root=tmp_path,
        )
    )
    row = json.loads(
        (output.output_dir / "case_results.jsonl").read_text(encoding="utf-8").strip()
    )

    assert row["result"]["confidence"] == 2 / 3
    assert row["metrics"]["trusted"] is False


def test_terminal_output_failure_does_not_create_case_failure(tmp_path, monkeypatch) -> None:
    project_dataset = Path(__file__).resolve().parents[1] / "data" / "cases.jsonl"
    case = load_cases(project_dataset)[:1]
    agent = JudgeAgent(
        QueueClient({"joint": [payload_for_case(case[0]) for _ in range(3)]})
    )

    def closed_terminal(*args, **kwargs):
        raise OSError(22, "Invalid argument")

    monkeypatch.setattr("builtins.print", closed_terminal)
    output = asyncio.run(
        run_benchmark(
            agent=agent,
            cases=case,
            modes=[EvaluationMode.JOINT],
            output_root=tmp_path,
        )
    )

    assert output.summary["model_failure_count"] == 0
    assert not (output.output_dir / "failures.jsonl").exists()
