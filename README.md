# Game Harness

Gamified multi-agent workbench. You describe a goal to the **Planner**;
it decomposes into a DAG of steps, the map generator projects the DAG
onto a hex map, sub-agents (scout / writer / coder / …) execute in
parallel, an **independent Judge Agent** scores every step, and the
whole thing renders as a React map with pixel avatars, chat panels,
verdict badges, and human-in-the-loop review.

> The runtime is a set of cordis plugins layered on top of
> [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
> (session / agent-loop / subagent / tools). No separate bridge
> process — the WebSocket endpoint the React app talks to is served
> directly by a plugin inside the DSH runtime.

## Repo layout

```
apps/
├── web/          React hex-map UI · React 18 + Vite + Zustand
├── desktop/      Electron shell spawning dsh-runtime
└── dsh-runtime/  DSH profile composing all game-harness plugins
                  + 8 persona directories (persona.md + manifest.yml)

packages/
├── shared/                        ServerEvent / ClientCommand wire types
├── dsh-events/                    internal plugin-to-plugin event types
├── dsh-plugin-llm-kimi/           LlmAdapter for kimi (OpenAI-compat)
├── dsh-plugin-tool-map-generator/ hex-map constraint solver + tool
├── dsh-plugin-plan-router/        route_plan tool
├── dsh-plugin-plan-executor/      DAG walker + retry/review logic
├── dsh-plugin-persona-registry/   loads personae/ manifests at boot
├── dsh-plugin-judge-external/     spawns the Python Judge daemon
├── dsh-plugin-session-host/       ctx.gameHarness facade (start / prompt / list)
└── dsh-plugin-web-transport/      /ws server + session-event projection

judge-agent/                       independent Python daemon
```

## Quick start

```bash
# One-time
nvm use 22
corepack enable
pnpm install

# Python venv for the Judge daemon (Python 3.11+)
cd judge-agent
python3 -m venv .venv
./.venv/bin/python -m pip install -e ".[dev]"
cd ..

# Configure secrets
cp apps/dsh-runtime/.env.example apps/dsh-runtime/.env
$EDITOR apps/dsh-runtime/.env    # set KIMI_API_KEY

# Boot both processes
pnpm dev
# → http://localhost:5173
```

Deeper reference: [docs/INSTALL.md](docs/INSTALL.md).

## Architecture at a glance

```
Web (React · 5173) ──WS── DSH runtime (Node · 7173) ──JSONL── Judge daemon (Python)
                              │
                              ├─ agent-loop           (planner = root agent)
                              ├─ subagents            (scout / analyst / writer / coder / …)
                              ├─ tools                (fs / bash / web + map_generate + route_plan)
                              ├─ session              (jsonl-backed history)
                              ├─ session-host         (ctx.gameHarness facade)
                              └─ web-transport        (/ws + event projection)
```

The web-transport plugin subscribes to DSH's `session/event` bus,
filters `assistant/message` / `user/message` / `tool/result` (plus our
custom `route/updated`, `map/projected`, `step/updated`,
`judge/verdict`, `worker/status` events), and projects them into the
`ServerEvent` protocol the React app speaks. The frontend sends
`plan.send` / `agent.reply` / `step.review.decide` commands over the
same socket; the session-host plugin routes them to the planner or
sub-agents via `agent.followup(...)`.

Deep dive: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Cordis subset we use: [docs/CORDIS-BASICS.md](docs/CORDIS-BASICS.md).

## Personae

Eight sub-agents ship out-of-box. Add / remove / edit under
`apps/dsh-runtime/personae/<id>/`:

| id        | tools it can call                                        | Judge stringency               |
|-----------|----------------------------------------------------------|--------------------------------|
| planner   | `route_plan`, `map_generate`                             | plan-level                     |
| scout     | `web_fetch`, `web_search`, `fs_read/write`               | 3-sample 0.66                  |
| analyst   | same as scout                                            | 3-sample 0.66                  |
| writer    | `fs_read/write`                                          | 1-sample 0.50                  |
| coder     | `fs_read/write/edit/search`, `bash_exec` (sandbox)       | 3-sample 0.75, review-on-ambiguous |
| designer  | `fs_read/write`                                          | 1-sample 0.50                  |
| reviewer  | `fs_read/write`, `web_fetch`                             | 1-sample 0.50                  |
| publisher | `fs_read/write`                                          | 1-sample 0.50                  |

Add a new persona: create the directory, write `persona.md` (system
prompt) and `manifest.yml`, restart `pnpm dev`. No code change.

## LLM configuration

The `llm-kimi` plugin ships a `DeepSeekAdapter`-based provider that
speaks the OpenAI-compatible chat/completions dialect. It defaults to:

- provider name: `kimi`
- model: `kimi-k2.6`
- base URL: `https://apicz.boyuerichdata.com/v1`

Override any of these via env (`KIMI_BASE_URL`) or per-agent config in
`apps/dsh-runtime/cordis.yml`. Only `KIMI_API_KEY` is required.

The judge daemon inherits `KIMI_API_KEY` / `KIMI_BASE_URL` when the
`JUDGE_*` equivalents are unset, so a single-key setup covers both
paths.

## Tests

```
pnpm test         # unit tests across every plugin + shared
pnpm test:e2e     # Playwright headless
pnpm build        # tsc + vite production build across every workspace
```

## License

MIT
