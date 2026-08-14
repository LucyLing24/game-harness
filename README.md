# Game Harness

Gamified multi-agent workbench. You describe a goal to the **Planner**;
it decomposes into a DAG of steps, the map generator projects the DAG
onto a hex map, sub-agents (scout / writer / coder / …) execute in
parallel, an **independent Judge Agent** scores every step, and the
whole thing renders as a React map with pixel avatars, chat panels,
verdict badges, and human-in-the-loop review.

> Fresh port over [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
> — game-harness is a set of cordis plugins on top of DSH's session /
> agent-loop / subagent / tools infrastructure.

## Repo layout

```
apps/
├── web/          React hex-map UI · React 18 + Vite + Zustand
├── desktop/      Electron shell spawning dsh-runtime
└── dsh-runtime/  DSH profile composing all game-harness plugins
                  + 8 persona directories (persona.md + manifest.yml)

packages/
├── shared/                       ServerEvent / ClientCommand wire types
├── dsh-events/                   internal plugin-to-plugin event types
├── dsh-plugin-llm-kimi/          LlmAdapter for kimi (OpenAI-compat)
├── dsh-plugin-tool-map-generator/ hex-map constraint solver + tool
├── dsh-plugin-plan-router/       route_plan tool
├── dsh-plugin-plan-executor/     DAG walker + retry/review logic
├── dsh-plugin-persona-registry/  loads personae/ manifests at boot
├── dsh-plugin-judge-external/    spawns the Python Judge daemon
├── dsh-plugin-session-host/      ctx.gameHarness facade (start/prompt/list)
└── dsh-plugin-web-transport/     /ws server + event projection

judge-agent/                       independent Python daemon (unchanged)
```

## Quick start

```bash
# One-time
nvm use 22
corepack enable
pnpm install
cd judge-agent && python3 -m venv .venv && .venv/bin/pip install -e ".[dev]" && cd ..

# Configure
cp apps/dsh-runtime/.env.example apps/dsh-runtime/.env
$EDITOR apps/dsh-runtime/.env   # KIMI_API_KEY at minimum

# Boot
pnpm dev
# → open http://localhost:5173
```

Full install / environment reference: [docs/INSTALL.md](docs/INSTALL.md).

## Architecture at a glance

```
Web (React) —WS— DSH runtime (Node) —JSONL— Judge daemon (Python)
                     │
                     ├─ agent-loop (planner is the root agent)
                     ├─ subagents (scout / analyst / writer / coder / …)
                     ├─ tools (fs / bash / web + map_generate + route_plan)
                     └─ session (jsonl + sqlite persistence)
```

Every DSH-side event (`session/message`, `subagent.finished`, our own
`route/updated`, `map/projected`, `step/updated`, `judge/verdict`,
`worker/status`) is projected by the **web-transport plugin** into the
`ServerEvent` protocol the React app already speaks. No separate bridge
process.

Deep dive: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Cordis subset we use: [docs/CORDIS-BASICS.md](docs/CORDIS-BASICS.md).

## Personae

Eight sub-agents ship out-of-box. Add / remove / edit under
`apps/dsh-runtime/personae/<id>/`:

| id | tools it can call                                     | Judge stringency |
|---|--------------------------------------------------------|-----------|
| planner   | `route_plan`, `map_generate`                   | plan-level |
| scout     | `web_fetch`, `web_search`, `fs_read/write`     | 3-sample 0.66 |
| analyst   | same as scout                                  | 3-sample 0.66 |
| writer    | `fs_read/write`                                | 1-sample 0.50 |
| coder     | `fs_read/write/edit/search`, `bash_exec` (sandbox) | 3-sample 0.75, review-on-ambiguous |
| designer  | `fs_read/write`                                | 1-sample 0.50 |
| reviewer  | `fs_read/write`, `web_fetch`                   | 1-sample 0.50 |
| publisher | `fs_read/write`                                | 1-sample 0.50 |

Add a new persona: create the directory, write `persona.md` (system
prompt) and `manifest.yml`, restart `pnpm dev`. No code change.

## Tests

```
pnpm test         # unit tests across every plugin + shared
pnpm test:e2e     # Playwright headless — 21 cases against mock DSH
pnpm build        # tsc + vite production build across every workspace
```

## License

MIT
