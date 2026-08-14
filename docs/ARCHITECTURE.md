# Architecture (post-DSH migration)

## Bird's-eye view

```
┌─────────────────────────────────────────────────────────────────────┐
│  Web (React + hex map · UNCHANGED)                                  │
│      HMR: vite dev :5173, proxies /ws → 7173                        │
│      Prod: bundled + served by DSH's host-frontend-static           │
│         ↑                                                            │
│         │ WebSocket · ServerEvent / ClientCommand (protocol frozen) │
│         ↓                                                            │
│  DSH runtime (single Node process on :7173)                         │
│    ├─ dsh-base plugins (session, agent-loop, subagent, tools,       │
│    │    tool-fs, tool-bash, tool-web, compaction, retry, sandbox)   │
│    │                                                                 │
│    ├─ @game-harness/dsh-plugin-llm-kimi        LlmAdapter           │
│    ├─ @game-harness/dsh-plugin-persona-registry ctx.personae        │
│    ├─ @game-harness/dsh-plugin-tool-map-generator  map_generate tool│
│    ├─ @game-harness/dsh-plugin-plan-router         route_plan tool  │
│    ├─ @game-harness/dsh-plugin-plan-executor       DAG walker       │
│    ├─ @game-harness/dsh-plugin-judge-external      Python daemon    │
│    └─ @game-harness/dsh-plugin-web-transport       /ws + projection │
│                                                                      │
│         │ JSONL / stdio                                              │
│         ↓                                                            │
│  Judge daemon (Python 3.14 · unchanged from OpenClaw era)           │
└─────────────────────────────────────────────────────────────────────┘
```

**Total processes**:
- Development: 2 (vite dev server + DSH runtime, plus its Judge daemon child)
- Production (Electron): 3 (Electron main + DSH runtime + Judge daemon)

Down from 3–4 in the OpenClaw era. The old `apps/bridge` Node process
disappeared; its logic moved into the DSH web-transport plugin
(HTTP+WS server, event projection, command translation) and the plan
executor plugin (DAG walking, retry/review, replan cap).

## Web / server contract

`packages/shared/src/index.ts` owns the wire types:

```
ServerEvent (server → web)
  snapshot | chat.message | agent.changed | plan.updated
  step.updated | evaluation.updated | session.reset
  sessions.list | session.detail | system.status | toast

ClientCommand (web → server)
  plan.send | agent.reply | step.review.decide
  session.history | sessions.list | session.get | agent.spawn (legacy)
```

Both sides run `isServerEvent()` / `isClientCommand()` type guards
before applying — a version-skew message toasts a "协议不匹配" warning
instead of crashing the UI.

## DSH-internal event vocabulary

Plugins inside the DSH runtime speak a distinct set of session events
(`packages/shared/src/dsh-events.ts`):

- `route/updated` — the planner submitted a fresh abstract DAG
- `map/projected` — the map-generator produced tile + xy assignments
- `step/updated` — the executor advanced a step's status
- `judge/verdict` — the Judge daemon returned a verdict
- `worker/status` — an agent sprite changed status

The web NEVER sees these directly. `dsh-plugin-web-transport`'s
projector combines them into `ServerEvent` frames (e.g. `route/updated`
+ `map/projected` → one `plan.updated`).

## Plan / Execution model

Two-step decomposition, split cleanly:

1. **Planner (root agent)** receives the user prompt, calls two tools
   in sequence:
   - `route_plan({ title, steps })` — abstract DAG, no visuals
   - `map_generate({ route })` — pure constraint solver, returns tile
     ids + xy coordinates + edges

2. **Executor (`plan-executor` plugin)** subscribes to `route/updated`
   and walks the DAG:
   - One parallel loop per owner
   - `ctx.subagents.start(spawn, { persona, toolFilter, model, ... })`
     for each ready step
   - `ctx.judge.evaluate(...)` after each step's reply
   - Retry / human-review / replan-cap logic (ported verbatim from the
     old bridge scheduler, plus the three race fixes surfaced by the
     Phase-7 unit tests)

## Persona catalogue

`apps/dsh-runtime/personae/<id>/`:
- `persona.md` — system prompt shown to the model
- `manifest.yml` — `{ id, name, provider, model, tools[], contextWindow, maxToolIters, judgeMode }`

The 8 shipped personae:

| id | tools | Judge repeats / threshold |
|---|---|---|
| planner   | route_plan, map_generate            | (plan-observer path) |
| scout     | web_fetch, web_search, fs_r/w       | 3 · 0.66 |
| analyst   | web_fetch, web_search, fs_r/w       | 3 · 0.66 |
| writer    | fs_r/w                              | 1 · 0.50 |
| coder     | fs_r/w, fs_edit, fs_search, bash    | 3 · 0.75 · reviewOnAmbiguous |
| designer  | fs_r/w                              | 1 · 0.50 |
| reviewer  | fs_r/w, web_fetch                   | 1 · 0.50 |
| publisher | fs_r/w                              | 1 · 0.50 |

`plan-executor` reads a persona's `judgeMode` and forwards it to the
Judge daemon per-call, letting different steps set different verdict
stringency.

## Judge daemon integration

`dsh-plugin-judge-external` spawns the Python `judge_daemon.py` as a
child process at plugin load, holds a JSONL-over-stdio client, and
publishes `ctx.judge.evaluate(request): Promise<response>` as a cordis
service. The executor consumes it; the daemon lifecycle is bounded by
the plugin's fiber (dispose on unload). Auto-restart on crash after
`restartDelayMs` (default 1s).

Env fallbacks:
- `JUDGE_API_KEY` > `KIMI_API_KEY` > `OPENCLAW_API_KEY` (legacy)
- `JUDGE_BASE_URL` > `KIMI_BASE_URL` > `OPENCLAW_BASE_URL`
- `JUDGE_MODEL` > `OPENCLAW_MODEL`

## Bridge?

There is no bridge process any more. `apps/bridge-legacy/` is kept for
reference and will be removed in a subsequent PR. Its responsibilities
mapped 1:1 onto DSH plugins:

| Old bridge concern | New home |
|---|---|
| chat/completions client | `dsh-plugin-llm-kimi` (reuses DeepSeekAdapter) |
| tools.ts (web_fetch, workspace_r/w) | DSH's `tool-web` + `tool-fs` (shipped) |
| scheduler.ts (DAG walker + retry + review) | `dsh-plugin-plan-executor` |
| judge/gateway.ts (Python daemon client) | `dsh-plugin-judge-external` |
| judge/observer.ts (plan-level verdict) | (executor-owned) |
| world/store.ts (chat + step + eval cache) | `dsh-plugin-web-transport` projector |
| world/persistence.ts (SQLite) | DSH's `session-persistence-sqlite` |
| /ws server + event mapping | `dsh-plugin-web-transport` |
| plan.send + agent.reply + step.review.decide | `dsh-plugin-web-transport` translator + executor |

## Custom event guard

Both wire boundaries validate:
- Bridge-side inbound (`ClientCommand`): the web-transport plugin uses
  `isClientCommand()` before dispatching. Malformed frames drop.
- Web-side inbound (`ServerEvent`): `apps/web/src/transport/bridge.ts`
  uses `isServerEvent()`. Unknown events toast "协议不匹配".

## Where things live

```
harness/
├── apps/
│   ├── web/                          UNCHANGED (React + hex map)
│   ├── desktop/                      spawns dsh-runtime (was bridge)
│   ├── dsh-runtime/                  cordis profile + 8 personae dirs
│   │   ├── cordis.yml                declarative plugin composition
│   │   └── personae/{planner,scout,writer,coder,designer,analyst,reviewer,publisher}
│   └── bridge-legacy/                kept as reference; removed in Phase 12
├── packages/
│   ├── shared/                       wire types + type guards
│   ├── skills/                       (unchanged; battle-report template)
│   ├── dsh-plugin-llm-kimi/          LlmAdapter for kimi (openai-compat)
│   ├── dsh-plugin-tool-map-generator/ hex-map constraint solver + tool
│   ├── dsh-plugin-plan-router/       route_plan tool
│   ├── dsh-plugin-plan-executor/     DAG walker (was scheduler.ts)
│   ├── dsh-plugin-persona-registry/  loads personae/ from disk
│   ├── dsh-plugin-judge-external/    spawns Python daemon (was gateway.ts)
│   └── dsh-plugin-web-transport/     /ws + event projection (was old bridge)
└── Judge_Agent_代码/                  Python daemon, protocol unchanged
```

## Testing

169 unit tests across 13 files.
21 Playwright E2E tests (mock-bridge unchanged — protocol survived).

The unit-testing pattern for each plugin: **pure logic in a class or
function with dependency injection, cordis wiring is a ~150-line
adapter that assembles real ctx services into the injected shape.**
Enables full test coverage without booting cordis or DSH.

## Notable Phase-7 bugs uncovered by the new tests

The old `apps/bridge/src/plan/scheduler.ts` had three races that the
port to `dsh-plugin-plan-executor` surfaced through unit tests:

1. **Double-park on review** — `ownerLoop` did its own `waitForReview`
   ON TOP OF the `runStep`'s inner one; a terminal-blocked step (max
   attempts hit) hung forever because the second waiter was never
   resolved.
2. **`cancelled` boolean race** — `startPlan(B)` set `cancelled = true`
   then immediately reset to `false` for its own benefit; the OLD run
   observed `false` in a microtask window and continued as if
   nothing happened. Replaced with a `currentToken` counter that hot
   loops compare against their captured `myToken`.
3. **`resolveReview` race with `waitForReview`** — an eager client
   could call resolve BEFORE the executor parked, dropping the
   decision. Added a `pendingReviewDecisions` buffer.

All three were latent in the old code; none had test coverage until
Phase 7's suite exercised the paths.
