from __future__ import annotations

import importlib.util
from pathlib import Path


def load_freeze_module():
    path = Path(__file__).resolve().parents[1] / "tools" / "freeze_dataset.py"
    spec = importlib.util.spec_from_file_location("freeze_dataset", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_label_review_counts_confirmed_and_pending_entries() -> None:
    module = load_freeze_module()
    text = "\n".join(
        [
            "- [x] 人工标签已确认",
            "- [ ] 人工标签已确认",
            "- [X] 人工标签已确认",
        ]
    )

    assert module.label_review_counts(text) == (2, 3)
