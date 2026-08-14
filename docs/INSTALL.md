# Install

## Prerequisites

| Tool     | Version         | Why                                                    |
|----------|-----------------|--------------------------------------------------------|
| Node.js  | ≥ 22 (recommend 22.19+ or 24+) | DSH runtime & web require Node 22+           |
| pnpm     | ≥ 9             | monorepo package manager                               |
| Python   | ≥ 3.10          | Judge Agent daemon (`judge-agent/`)                    |

## One-shot install

```bash
# 1. Node + pnpm (macOS/Linux)
nvm install 22 && nvm use 22
corepack enable

# 2. JS deps (workspace-wide)
pnpm install

# 3. Judge Agent Python venv (one-time)
cd judge-agent
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"
cd ..

# 4. Configure secrets (see .env template in apps/dsh-runtime)
cp apps/dsh-runtime/.env.example apps/dsh-runtime/.env
$EDITOR apps/dsh-runtime/.env    # set KIMI_API_KEY

# 5. Boot everything
pnpm dev
```

## What `pnpm dev` runs

Two processes in parallel:
- `apps/dsh-runtime` — the DSH runtime hosting all our plugins
  (LLM adapter, personae, planner, executor, judge, web-transport).
  It serves `/ws` on port `7173`. It also spawns the Judge Agent
  Python daemon as its own subprocess.
- `apps/web` — Vite dev server on port `5173`, proxies `/ws` to `7173`.

Open <http://localhost:5173>.

## Configuration reference

`apps/dsh-runtime/.env` (or shell exports):

| Env var                  | Default                                                | Purpose |
|--------------------------|--------------------------------------------------------|---------|
| `KIMI_API_KEY`           | required                                               | LLM bearer token |
| `KIMI_BASE_URL`          | `https://apicz.boyuerichdata.com/v1`                   | OpenAI-compatible endpoint |
| `JUDGE_PYTHON`           | `<repo>/judge-agent/.venv/bin/python`                  | Interpreter for the Judge daemon |
| `JUDGE_API_KEY`          | falls back to `KIMI_API_KEY`                           | Judge's own LLM credential |
| `JUDGE_BASE_URL`         | falls back to `KIMI_BASE_URL`                          | Judge's own endpoint |
| `JUDGE_MODEL`            | `kimi-k2.6`                                            | Judge model id |
| `HARNESS_PORT`           | `7173`                                                 | Web-transport WS port |
| `ALLOW_ORIGIN`           | `http://localhost:5173`                                | CORS for the web dev server |
| `WEB_FETCH_ALLOWLIST`    | (empty = any public host)                              | Comma-separated hostname allowlist for `web_fetch` |
| `HARNESS_WORKSPACE`      | `<repo>/.data/workspace`                               | Where sub-agents' `workspace_write` files land |

`OPENCLAW_API_KEY` / `OPENCLAW_BASE_URL` / `OPENCLAW_MODEL` are still
read as *legacy fallbacks* — a dev migrating from the old bridge can
leave `.env` untouched and everything keeps working.

## Doctor (rebuilding this later)

There is no `pnpm doctor` any more — the check surface is:

```bash
pnpm test        # 150+ unit tests
pnpm test:e2e    # 21 Playwright cases (headless)
pnpm build       # every workspace TS + vite production build
```

Any of the three going red is the "doctor is unhappy" signal.

## Electron desktop bundle

```bash
pnpm --filter @game-harness/web build
pnpm --filter @game-harness/desktop build:main
pnpm --filter @game-harness/desktop package
# Mac: apps/desktop/dist/*.dmg
# Windows: apps/desktop/dist/*.exe (must be built on Windows)
```

Desktop main spawns `dsh-runtime` as a child; the packaged binary
carries both. The Python judge daemon requires an already-installed
Python 3.10+ on the target machine (bundling Python is out of scope
for the first release).
