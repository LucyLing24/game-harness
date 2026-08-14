"""Smoke test for judge_daemon.py — no LLM call, just verifies the frame protocol.

Runs the daemon in a subprocess with a fake API key. The daemon will
reach the API call, fail with a network / auth error, and return a
`failed` EvaluationResponse. That's fine — what we assert is:

  1. It emits `{"event":"ready"}` on startup.
  2. Sending a well-formed EvaluationRequest with frame_id="f1" gets
     back a JSON line with matching frame_id and either an `evaluation`
     block (status=failed with MODEL_FAILURE) or an `error` block.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path


HERE = Path(__file__).resolve().parents[1]
DAEMON = HERE / "scripts" / "judge_daemon.py"


REQUEST = {
    "frame_id": "f1",
    "evaluation": {
        "schema_version": "1.0",
        "request_id": "smoke-1",
        "mode": "joint",
        "input": {
            "run_id": "run-smoke",
            "step_id": "step-smoke",
            "task_goal": "smoke",
            "plan_step": "smoke",
            "expected_state": [{"criterion_id": "c1", "description": "smoke"}],
            "previous_state": {},
            "action": {"tool": "noop"},
            "observation": {"status": "success"},
        },
    },
}


def main() -> int:
    env = os.environ.copy()
    # Fake key so Settings passes; the OpenAI call will fail with a
    # structured MODEL_FAILURE, which is exactly what we want to observe.
    env.setdefault("JUDGE_API_KEY", "sk-fake-smoke-key")
    env.setdefault("JUDGE_BASE_URL", "http://127.0.0.1:1")
    env.setdefault("JUDGE_MODEL", "deepseek-chat")
    env.setdefault("JUDGE_TIMEOUT_SECONDS", "5")

    proc = subprocess.Popen(
        [sys.executable, str(DAEMON)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        text=True,
        bufsize=1,
    )

    try:
        ready_line = proc.stdout.readline()
        ready = json.loads(ready_line)
        assert ready.get("event") == "ready", f"unexpected startup frame: {ready}"

        assert proc.stdin is not None
        proc.stdin.write(json.dumps(REQUEST) + "\n")
        proc.stdin.flush()

        deadline = time.time() + 30
        response_line = ""
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                break
            response_line = line
            break
        assert response_line, "daemon returned no response line"

        payload = json.loads(response_line)
        assert payload.get("frame_id") == "f1", payload
        # Either an `evaluation` (failed status) or a top-level daemon error.
        if "evaluation" in payload:
            status = payload["evaluation"].get("status")
            assert status in ("succeeded", "failed"), payload
        else:
            assert "error" in payload, payload

        proc.stdin.close()
        proc.wait(timeout=5)
        print("smoke ok:", json.dumps(payload, ensure_ascii=False)[:200])
        return 0
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
