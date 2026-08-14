from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path


def label_review_counts(text: str) -> tuple[int, int]:
    entries = re.findall(r"^- \[([ xX])\] 人工标签已确认\s*$", text, flags=re.MULTILINE)
    confirmed = sum(marker.lower() == "x" for marker in entries)
    return confirmed, len(entries)


def main() -> None:
    project = Path(__file__).resolve().parents[1]
    dataset = project / "data" / "cases.jsonl"
    manifest_path = dataset.parent / "dataset_manifest.json"
    review_path = project / "docs" / "LABEL_REVIEW.md"
    if manifest_path.exists():
        raise RuntimeError(f"Dataset is already frozen: {manifest_path}")

    rows = [json.loads(line) for line in dataset.read_text(encoding="utf-8").splitlines() if line]
    confirmed, review_entries = label_review_counts(review_path.read_text(encoding="utf-8"))
    if review_entries != len(rows) or confirmed != len(rows):
        raise RuntimeError(
            "Dataset cannot be frozen before every label is manually confirmed in "
            f"{review_path}. confirmed={confirmed}, required={len(rows)}, "
            f"review_entries={review_entries}"
        )
    distribution = Counter(row["expected"]["verdict"] for row in rows)
    manifest = {
        "status": "frozen",
        "frozen_at": datetime.now(UTC).isoformat(),
        "file": dataset.name,
        "sha256": hashlib.sha256(dataset.read_bytes()).hexdigest(),
        "case_count": len(rows),
        "verdict_distribution": dict(sorted(distribution.items())),
        "label_review": {
            "status": "confirmed",
            "confirmed": confirmed,
            "required": len(rows),
        },
    }
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
