from __future__ import annotations

import asyncio
import json
from pathlib import Path

from judge_agent import JudgeAgent, Settings


async def main() -> None:
    request_path = Path(__file__).with_name("input.json")
    request = json.loads(request_path.read_text(encoding="utf-8"))
    judge = JudgeAgent(Settings.from_env().build_client())
    response = await judge.evaluate_request(request)
    print(response.model_dump_json(indent=2, by_alias=True))


if __name__ == "__main__":
    asyncio.run(main())
