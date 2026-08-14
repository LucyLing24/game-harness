from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

from .benchmark import load_cases, run_benchmark, validate_dataset
from .evaluators import JudgeAgent
from .models import EvaluationMode, EvaluationResponse, EvaluationStatus
from .settings import Settings


def project_root() -> Path:
    return Path(__file__).resolve().parents[2]


def parse_modes(value: str) -> list[EvaluationMode]:
    if value == "both":
        return [EvaluationMode.JOINT, EvaluationMode.MODULAR]
    return [EvaluationMode(value)]


async def run_live(args: argparse.Namespace, cases: list) -> None:
    settings = Settings.from_env()
    agent = JudgeAgent(settings.build_client())
    modes = parse_modes(args.mode)
    output = await run_benchmark(
        agent=agent,
        cases=cases,
        modes=modes,
        output_root=Path(args.output),
    )
    print(json.dumps(output.summary, ensure_ascii=False, indent=2))
    print(f"Results: {output.output_dir}")


async def run_evaluate(args: argparse.Namespace) -> int:
    payload = (
        sys.stdin.buffer.read()
        if args.input == "-"
        else Path(args.input).read_bytes()
    )
    judge = JudgeAgent(Settings.from_env().build_client())
    response_json = await judge.evaluate_json(payload)
    response = EvaluationResponse.model_validate_json(response_json)
    formatted = json.dumps(
        json.loads(response_json),
        ensure_ascii=False,
        indent=2,
    )
    if args.output == "-":
        print(formatted)
    else:
        Path(args.output).write_text(formatted + "\n", encoding="utf-8")
        print(f"Result: {args.output}")
    return 0 if response.status == EvaluationStatus.SUCCEEDED else 2


def build_parser() -> argparse.ArgumentParser:
    root = project_root()
    default_dataset = root / "data" / "cases.jsonl"
    parser = argparse.ArgumentParser(description="Judge Agent benchmark")
    subparsers = parser.add_subparsers(dest="command", required=True)

    validate = subparsers.add_parser("validate", help="validate the labeled dataset")
    validate.add_argument("--dataset", default=str(default_dataset))

    smoke = subparsers.add_parser("smoke", help="run one case against the live model")
    smoke.add_argument("--dataset", default=str(default_dataset))
    smoke.add_argument("--case-id", default="C01")
    smoke.add_argument("--mode", choices=["joint", "modular", "both"], default="both")
    smoke.add_argument("--output", default=str(root / "results"))

    benchmark = subparsers.add_parser("benchmark", help="run the complete live benchmark")
    benchmark.add_argument("--dataset", default=str(default_dataset))
    benchmark.add_argument("--mode", choices=["joint", "modular", "both"], default="both")
    benchmark.add_argument("--output", default=str(root / "results"))

    evaluate = subparsers.add_parser(
        "evaluate",
        help="evaluate one JSON request and emit one JSON response",
    )
    evaluate.add_argument("--input", default="-", help="request JSON path or - for stdin")
    evaluate.add_argument("--output", default="-", help="response JSON path or - for stdout")
    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()

    if args.command == "evaluate":
        raise SystemExit(asyncio.run(run_evaluate(args)))

    cases = load_cases(Path(args.dataset))

    if args.command == "validate":
        print(json.dumps(validate_dataset(cases), ensure_ascii=False, indent=2))
        return

    if args.command == "smoke":
        selected = [case for case in cases if case.case_id == args.case_id]
        if not selected:
            parser.error(f"Unknown case id: {args.case_id}")
        asyncio.run(run_live(args, selected))
        return

    asyncio.run(run_live(args, cases))


if __name__ == "__main__":
    main()
