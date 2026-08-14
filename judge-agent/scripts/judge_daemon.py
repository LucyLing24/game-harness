"""Long-running stdio daemon around JudgeAgent.evaluate_request.

The harness Bridge (Node) spawns this script once, then streams JSONL
frames over stdin/stdout. Each request maps 1:1 to a response, tagged
with the same frame_id so the caller can multiplex.

Frame protocol
--------------
One JSON object per line. Requests carry a `frame_id` (string) and an
`evaluation` field with the standard EvaluationRequest payload. Responses
echo the `frame_id` and include either `evaluation` (the standard
EvaluationResponse) or a top-level `error` object for daemon-level
failures (e.g. request could not be parsed at all).

The daemon writes a single startup line `{"event":"ready"}` so the Node
side knows the interpreter has finished importing everything.
"""

from __future__ import annotations

import asyncio
import json
import queue
import sys
import threading
import traceback
from typing import Any

from judge_agent import JudgeAgent, Settings


def _write(line: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(line, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _reader_thread(q: "queue.Queue[str | None]") -> None:
    """Blocking readline loop on a worker thread.

    asyncio.connect_read_pipe over sys.stdin is finicky across Python
    versions and pipe types (works on TTY, throws on /dev/null and some
    subprocess pipes). A dedicated reader thread + queue is simpler and
    works uniformly on macOS/Linux/Windows.
    """
    while True:
        line = sys.stdin.readline()
        if not line:
            q.put(None)  # EOF
            return
        q.put(line)


async def _serve() -> None:
    try:
        settings = Settings.from_env()
        judge = JudgeAgent(settings.build_client())
    except Exception as exc:  # noqa: BLE001 - startup errors must surface
        _write({"event": "fatal", "message": str(exc), "trace": traceback.format_exc()})
        return

    _write({"event": "ready", "model": settings.model, "base_url": settings.base_url})

    q: "queue.Queue[str | None]" = queue.Queue()
    threading.Thread(target=_reader_thread, args=(q,), daemon=True).start()

    loop = asyncio.get_running_loop()

    while True:
        # Bridge stdin to asyncio without blocking the loop.
        raw = await loop.run_in_executor(None, q.get)
        if raw is None:
            return  # Parent closed stdin — clean shutdown.
        line = raw.strip()
        if not line:
            continue

        frame_id = ""
        try:
            frame = json.loads(line)
        except json.JSONDecodeError as exc:
            _write(
                {
                    "frame_id": "",
                    "error": {
                        "code": "INVALID_FRAME",
                        "message": f"could not parse JSON frame: {exc}",
                    },
                }
            )
            continue

        if not isinstance(frame, dict):
            _write(
                {
                    "frame_id": "",
                    "error": {
                        "code": "INVALID_FRAME",
                        "message": "frame must be a JSON object",
                    },
                }
            )
            continue

        frame_id = str(frame.get("frame_id", ""))
        request = frame.get("evaluation")
        if not isinstance(request, dict):
            _write(
                {
                    "frame_id": frame_id,
                    "error": {
                        "code": "INVALID_FRAME",
                        "message": "frame.evaluation must be a JSON object",
                    },
                }
            )
            continue

        try:
            response = await judge.evaluate_request(request)
            _write(
                {
                    "frame_id": frame_id,
                    "evaluation": json.loads(response.model_dump_json(by_alias=True)),
                }
            )
        except Exception as exc:  # noqa: BLE001 - report + keep serving
            _write(
                {
                    "frame_id": frame_id,
                    "error": {
                        "code": "DAEMON_ERROR",
                        "message": str(exc),
                        "trace": traceback.format_exc(),
                    },
                }
            )


def main() -> None:
    try:
        asyncio.run(_serve())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
