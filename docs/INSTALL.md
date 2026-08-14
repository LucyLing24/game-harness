# Install

## Prerequisites

| Tool      | Version | Why                            |
|-----------|---------|--------------------------------|
| Node.js   | ≥ 20    | bridge / web / desktop runtime |
| pnpm      | ≥ 9     | monorepo package manager       |
| OpenClaw  | latest  | the agent gateway              |

The `scripts/setup.sh` (macOS/Linux) and `scripts/setup.ps1` (Windows)
will check and try to install each.

## What the setup script does

1. Verifies `node >= 20`
2. Enables `pnpm` via `corepack enable` (or asks you to install it)
3. Runs `npm i -g openclaw@latest` if `openclaw` is missing
4. Runs `openclaw onboard --install-daemon` if the daemon at
   `127.0.0.1:18789` isn't responding
5. `pnpm install` to fetch JS deps
6. Symlinks `packages/agents` → `~/.openclaw/workspace/game-harness`
7. Runs `doctor` to confirm everything is green

## Manual install

If the script fails or you prefer step-by-step:

```bash
# 1. Node + pnpm
corepack enable

# 2. OpenClaw
npm i -g openclaw@latest
openclaw onboard --install-daemon
curl http://127.0.0.1:18789/health   # should return ok

# 3. Workspace
pnpm install
pnpm link:agents

# 4. Run
pnpm dev
```

## Troubleshooting

| Symptom                                  | Fix                                          |
|------------------------------------------|----------------------------------------------|
| `[bridge] openclaw offline` forever      | `openclaw daemon start` then refresh browser |
| 5173 already in use                      | edit `apps/web/vite.config.ts` `server.port` |
| 7173 already in use                      | set `PORT=...` in `apps/bridge/.env`         |
| Windows symlink permission denied        | run setup as Administrator (script uses Junction, which is normally ok) |
| Electron build hangs on Mac signing      | `CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter @game-harness/desktop package` |
