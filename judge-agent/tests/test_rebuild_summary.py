from __future__ import annotations

import importlib.util
from pathlib import Path


def load_rebuild_module():
    path = Path(__file__).resolve().parents[1] / "tools" / "rebuild_summary.py"
    spec = importlib.util.spec_from_file_location("rebuild_summary", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_rebuild_deduplicates_results_and_classifies_failures() -> None:
    module = load_rebuild_module()
    row = {"case_id": "C01", "mode": "joint"}
    rows = module.unique_results([row, dict(row)])
    warnings, failures = module.classify_failures(
        rows,
        [
            {"case_id": "C01", "mode": "joint", "error": "terminal closed"},
            {"case_id": "C02", "mode": "joint", "error": "model failed"},
        ],
    )

    assert rows == [row]
    assert [item["case_id"] for item in warnings] == ["C01"]
    assert [item["case_id"] for item in failures] == ["C02"]
