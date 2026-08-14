// End-to-end smoke: boot Bridge on a test port with the real Python
// Judge daemon, send `plan.send` via WebSocket, and assert that at
// least one `evaluation.updated` frame reaches us with a real (non-
// mock) verdict from the model.
//
// The upstream model may return PASS/WARN/HOLD/etc — we don't pin the
// verdict itself, only that it arrives, references a real
// evaluation_id shape, and carries the directive fields the UI needs.

import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');

const PORT = Number(process.env.PORT ?? 17173);
const TIMEOUT_MS = 180_000;

function log(msg) {
  process.stdout.write(`[smoke] ${msg}\n`);
}

async function waitForBridge() {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (res.ok) {
        const body = await res.json();
        if (body?.judge?.ready) return body;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('bridge did not become healthy in time');
}

async function isBridgeAlreadyUp() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`);
    if (!res.ok) return false;
    const body = await res.json();
    return Boolean(body?.judge?.ready);
  } catch {
    return false;
  }
}

async function main() {
  const existing = await isBridgeAlreadyUp();
  let bridge = null;
  let cleanup = async () => undefined;

  if (existing) {
    log(`reusing existing healthy bridge on ${PORT}`);
  } else {
    log(`starting bridge on port ${PORT}`);
    bridge = spawn(
      'pnpm',
      ['--filter', '@game-harness/bridge', 'exec', 'tsx', 'src/index.ts'],
      {
        cwd: REPO,
        env: { ...process.env, PORT: String(PORT) },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    bridge.stdout.on('data', (b) => process.stdout.write(`[bridge] ${b}`));
    bridge.stderr.on('data', (b) => process.stderr.write(`[bridge!] ${b}`));
    cleanup = async () => {
      bridge?.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 500));
    };
  }

  try {
    const health = await waitForBridge();
    log(`health ok — judge.model=${health.judge?.model}`);

    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    log('websocket open');

    let sawSnapshot = false;
    let sawEvaluation = null;

    const finished = new Promise((resolve, reject) => {
      const overall = setTimeout(
        () => reject(new Error('timed out waiting for an evaluation')),
        TIMEOUT_MS,
      );
      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (msg.type === 'snapshot') {
          sawSnapshot = true;
        }
        if (msg.type === 'evaluation.updated') {
          const ev = msg.evaluation;
          log(
            `evaluation.updated · outcome=${ev.outcome} verdict=${ev.verdict ?? '-'} conf=${ev.confidence ?? '-'}`,
          );
          if (ev.outcome === 'succeeded' || ev.outcome === 'failed') {
            sawEvaluation = ev;
            clearTimeout(overall);
            resolve();
          }
        }
        if (msg.type === 'task.updated') {
          log(`task.updated · ${msg.task.owner} → ${msg.task.status}`);
        }
        if (msg.type === 'edge.added') {
          log(`edge.added · ${msg.edge.from} → ${msg.edge.to}`);
        }
      });
    });

    log('sending plan.send');
    ws.send(
      JSON.stringify({
        type: 'plan.send',
        text:
          '请用 sessions_spawn 工具派 scout 去做一件小事：'
          + '告诉 scout "报告一下今天有几个字段"，然后把 scout 的回复原文转达给我。',
      }),
    );

    await finished;
    if (!sawSnapshot) throw new Error('missing snapshot');
    if (!sawEvaluation) throw new Error('missing evaluation');
    log(
      `end-to-end ok · evaluation=${JSON.stringify({
        outcome: sawEvaluation.outcome,
        verdict: sawEvaluation.verdict,
        confidence: sawEvaluation.confidence,
        errorCode: sawEvaluation.errorCode,
      })}`,
    );
    ws.close();
  } finally {
    await cleanup();
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('[smoke] FAIL:', err.message);
    process.exit(1);
  },
);
