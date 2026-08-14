# Game Harness

游戏化的多智能体 harness，基于 [OpenClaw](https://openclaw.dev) 的 multi-agent 机制：
**Plan 参谋长** + 6 个职能小队（侦察 / 文案 / 设计 / 数据 / 审校 / 上线）。
前端是 React 地图，每个 agent 是一个像素小人，点开有聊天窗，
小队之间的调度关系实时画成连线。

> 设计稿见：[../openclaw-多智能体游戏化架构设计.md](../openclaw-多智能体游戏化架构设计.md)

## 结构

```
game-harness/
├── apps/
│   ├── web/        React + Vite，地图 + 小人 + 聊天 + react-flow
│   ├── bridge/     Node 薄壳，连 OpenClaw gateway → 推给 web
│   └── desktop/    Electron 壳，打包成 Mac/Win/Linux 桌面应用
├── packages/
│   ├── shared/     bridge ↔ web 的协议类型
│   ├── agents/     Plan + 6 个职能的 SOUL.md / agent.json
│   └── skills/     共享 SKILL.md（战报模板等）
└── scripts/        setup.sh / doctor.sh （+ Windows .ps1 版本）
```

## 一键安装（从 0 开始）

### macOS / Linux

```bash
git clone https://github.com/LucyLing24/agent-harness.git
cd agent-harness/game-harness
./scripts/setup.sh        # 检查 node/pnpm，装 openclaw，起 daemon，链 agents
pnpm dev                  # 同时起 bridge (7173) + web (5173)
```

### Windows (PowerShell)

```powershell
git clone https://github.com/LucyLing24/agent-harness.git
cd agent-harness\game-harness
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
pnpm dev
```

打开 http://localhost:5173 即可。

### 已经有 OpenClaw 的人

跳过 setup，直接：

```bash
pnpm install
pnpm link:agents          # 把 packages/agents 软链到 ~/.openclaw/workspace
pnpm dev
```

## Electron 桌面壳

```bash
pnpm --filter @game-harness/web build
pnpm --filter @game-harness/desktop package
# Mac: 产物在 apps/desktop/dist/*.dmg
# Win: 产物在 apps/desktop/dist/*.exe (在 Windows 上执行)
```

开发期：

```bash
pnpm dev:web              # 终端 1
pnpm dev:bridge           # 终端 2
pnpm dev:desktop          # 终端 3，载入 http://localhost:5173
```

## 体检

```bash
pnpm doctor               # 或 ./scripts/doctor.sh
```

显示 node / pnpm / openclaw / daemon / agents / judge 是否就绪。

## 审判者 Judge Agent

每次子 agent 完成一步都会送到 Judge Agent 打分，`verdict`（PASS/WARN/HOLD/BLOCK/DEVIATE/REVIEW）+ `directive` 决定要不要重试或走人工复核。UI 左侧栏底部的 **审判日志** 显示每条评价，REVIEW 状态会出现 **批准 / 打回** 按钮。

默认情况下 Judge 用的 API key / base URL / model 直接**复用** `apps/bridge/.env` 里的 `OPENCLAW_*`。首次运行前装一次依赖：

```bash
cd Judge_Agent_代码
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"
```

要独立配置就设 `JUDGE_API_KEY` / `JUDGE_BASE_URL` / `JUDGE_MODEL`；要换 Python 就设 `JUDGE_PYTHON`（默认 `Judge_Agent_代码/.venv/bin/python`）。Bridge 启动时会 spawn `Judge_Agent_代码/scripts/judge_daemon.py` 作为常驻子进程，用 JSONL 帧协议通信；进程崩了会 1s 后自动重启。

## 测试

```bash
pnpm test          # Vitest 单测（tree/layout/store + 真 Python 子进程冒烟）
pnpm test:e2e      # Playwright UI 冒烟 + verdict 场景（mock bridge）
pnpm test:live     # 端到端真跑：起 bridge，发一条 plan.send，等 Judge 真回复
```

`pnpm test:e2e` 用 mock bridge，独立端口（19173/19174），不影响本地 dev。
`pnpm test:live` 会调**真的 LLM**，需要 `apps/bridge/.env` 里配好 key。

## 架构（一张图）

```
┌──────────────┐  WebSocket   ┌───────────────┐   WebSocket    ┌──────────────────┐
│   React Web  │ ───────────▶ │  Bridge (Node)│ ─────────────▶ │  OpenClaw Gateway│
│  地图/小人/  │ ◀─── push ─── │ 事件聚合+鉴权 │ ◀── events ─── │  127.0.0.1:18789 │
│  聊天/连线   │              └───────────────┘                 └──────────────────┘
└──────────────┘                                                         │
                                                                         ▼
                                                          Plan + 6 职能 sub-agents
```

- Bridge **不实现** gateway，只代理事件和命令
- Web **不存** 业务状态，全部来自 bridge 推送
- OpenClaw 升级时 bridge 几乎不需要改

## 下一步

- [ ] Bridge: 校准 OpenClaw operator 协议事件名（当前是占位）
- [ ] Web: 像素小人加入 idle/walk 动画
- [ ] 把 [openclaw-dashboard](../openclaw-dashboard) 的 widget 嵌进右侧战报栏
- [ ] 写 cron heartbeat，让小队每日主动播报
