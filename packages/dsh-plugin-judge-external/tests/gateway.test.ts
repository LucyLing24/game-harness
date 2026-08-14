import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { JudgeGateway, DEFAULT_TIMEOUT_MS } from '../src/gateway';
import { buildEnv } from '../src/index';
import type {
  JudgeEvaluationRequest,
  JudgeEvaluationResponse,
} from '../src/types';

// ─── Fake child process ───────────────────────────────────────────
// Emulates spawn(python, [daemon]).stdio: stdin (writable), stdout
// (readable line-delimited JSON), stderr, plus 'exit' events. Tests
// drive the wire protocol from the outside.

class FakeChild extends EventEmitter {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  writes: string[] = [];
  killed = false;

  constructor() {
    super();
    const writes = this.writes;
    this.stdin = new Writable({
      write(chunk, _enc, cb) {
        writes.push(chunk.toString('utf8'));
        cb();
      },
    });
    this.stdout = new Readable({ read() {} });
    this.stderr = new Readable({ read() {} });
  }
  /** Push one JSONL line into stdout as the daemon would. */
  emitLine(obj: unknown) {
    this.stdout.push(JSON.stringify(obj) + '\n');
  }
  kill(_signal?: string) {
    this.killed = true;
    setImmediate(() => this.emit('exit', 0));
  }
}

function makeSpawn() {
  const spawns: FakeChild[] = [];
  const spawnFn = vi.fn(() => {
    const c = new FakeChild();
    spawns.push(c);
    return c as unknown as ReturnType<typeof import('node:child_process').spawn>;
  });
  return { spawnFn, spawns };
}

const req: JudgeEvaluationRequest = {
  input: {
    run_id: 's1',
    step_id: 's1-a1',
    task_goal: 'test',
    plan_step: 'test',
    expected_state: [],
    previous_state: {},
    action: {},
    observation: {},
  },
};

describe('JudgeGateway', () => {
  let g: JudgeGateway | null = null;
  afterEach(async () => {
    if (g) await g.stop();
    g = null;
  });

  it('emits ready after daemon posts { event: "ready" }', async () => {
    const { spawnFn, spawns } = makeSpawn();
    const onReady = vi.fn();
    g = new JudgeGateway({
      python: 'py',
      daemonPath: 'daemon.py',
      spawnFn,
      onReady,
    });
    const startP = g.start();
    // Emit ready ASAP.
    spawns[0]!.emitLine({ event: 'ready', model: 'kimi-k2.6', base_url: 'https://x' });
    await startP;
    expect(g.isReady()).toBe(true);
    expect(g.getStartupInfo()).toEqual({ model: 'kimi-k2.6', baseUrl: 'https://x' });
    expect(onReady).toHaveBeenCalledWith({ model: 'kimi-k2.6', baseUrl: 'https://x' });
  });

  it('start() times out gracefully after 5s if daemon never becomes ready', async () => {
    vi.useFakeTimers();
    const { spawnFn } = makeSpawn();
    g = new JudgeGateway({ python: 'py', daemonPath: 'daemon.py', spawnFn });
    const startP = g.start();
    vi.advanceTimersByTime(5_100);
    await startP;
    expect(g.isReady()).toBe(false);
    vi.useRealTimers();
  });

  it('evaluate() round-trips a request through frame_id correlation', async () => {
    const { spawnFn, spawns } = makeSpawn();
    g = new JudgeGateway({ python: 'py', daemonPath: 'daemon.py', spawnFn });
    const startP = g.start();
    spawns[0]!.emitLine({ event: 'ready' });
    await startP;

    const evalP = g.evaluate(req);
    // The gateway wrote exactly one JSONL frame with a UUID frame_id.
    expect(spawns[0]!.writes).toHaveLength(1);
    const written = JSON.parse(spawns[0]!.writes[0]!.trim());
    expect(typeof written.frame_id).toBe('string');
    expect(written.evaluation).toEqual(req);

    // Daemon replies with matching frame_id.
    spawns[0]!.emitLine({
      frame_id: written.frame_id,
      evaluation: {
        status: 'succeeded',
        result: {
          evaluation_id: 'ev-1',
          verdict: 'PASS',
          next_action: 'CONTINUE',
          confidence: 0.9,
          progress_score: 1,
          alignment_level: 3,
          reason_code: 'NONE',
          evidence: [],
          directive: {
            action: 'CONTINUE',
            advance_plan: true,
            requires_human_review: false,
            target_step_id: null,
            instruction: 'ok',
          },
        },
      },
    });
    const res = (await evalP) as Extract<JudgeEvaluationResponse, { status: 'succeeded' }>;
    expect(res.status).toBe('succeeded');
    expect(res.result.verdict).toBe('PASS');
  });

  it('evaluate() returns DAEMON_UNAVAILABLE when child stdin not writable', async () => {
    const { spawnFn, spawns } = makeSpawn();
    g = new JudgeGateway({ python: 'py', daemonPath: 'daemon.py', spawnFn });
    const startP = g.start();
    spawns[0]!.emitLine({ event: 'ready' });
    await startP;
    // Simulate daemon death by ending stdin.
    spawns[0]!.stdin.end();
    // Wait one tick for stream state to update.
    await new Promise((r) => setImmediate(r));
    const res = await g.evaluate(req);
    expect(res.status).toBe('failed');
    if (res.status === 'failed') expect(res.error.code).toBe('DAEMON_UNAVAILABLE');
  });

  it('evaluate() surfaces daemon-side error frames as failed', async () => {
    const { spawnFn, spawns } = makeSpawn();
    g = new JudgeGateway({ python: 'py', daemonPath: 'daemon.py', spawnFn });
    const startP = g.start();
    spawns[0]!.emitLine({ event: 'ready' });
    await startP;

    const evalP = g.evaluate(req);
    const written = JSON.parse(spawns[0]!.writes[0]!.trim());
    spawns[0]!.emitLine({
      frame_id: written.frame_id,
      error: { code: 'MODEL_TIMEOUT', message: 'took too long' },
    });
    const res = await evalP;
    expect(res.status).toBe('failed');
    if (res.status === 'failed') {
      expect(res.error.code).toBe('MODEL_TIMEOUT');
      expect(res.error.retryable).toBe(false);
    }
  });

  it('evaluate() times out per opts.timeoutMs', async () => {
    vi.useFakeTimers();
    const { spawnFn, spawns } = makeSpawn();
    g = new JudgeGateway({
      python: 'py',
      daemonPath: 'daemon.py',
      spawnFn,
      timeoutMs: 1000,
    });
    const startP = g.start();
    spawns[0]!.emitLine({ event: 'ready' });
    await startP;
    const evalP = g.evaluate(req);
    vi.advanceTimersByTime(1_100);
    const res = await evalP;
    expect(res.status).toBe('failed');
    if (res.status === 'failed') expect(res.error.code).toBe('MODEL_TIMEOUT');
    vi.useRealTimers();
  });

  it('auto-restarts on daemon exit after restartDelayMs', async () => {
    vi.useFakeTimers();
    const { spawnFn, spawns } = makeSpawn();
    g = new JudgeGateway({
      python: 'py',
      daemonPath: 'daemon.py',
      spawnFn,
      restartDelayMs: 500,
    });
    const startP = g.start();
    spawns[0]!.emitLine({ event: 'ready' });
    await startP;
    // Simulate crash.
    spawns[0]!.emit('exit', 137);
    expect(spawnFn).toHaveBeenCalledTimes(1); // no immediate respawn
    vi.advanceTimersByTime(550);
    expect(spawnFn).toHaveBeenCalledTimes(2); // respawned
    vi.useRealTimers();
  });

  it('stop() cancels pending restarts and rejects in-flight evaluations', async () => {
    const { spawnFn, spawns } = makeSpawn();
    g = new JudgeGateway({ python: 'py', daemonPath: 'daemon.py', spawnFn });
    const startP = g.start();
    spawns[0]!.emitLine({ event: 'ready' });
    await startP;
    const pending = g.evaluate(req);
    await g.stop();
    const res = await pending;
    expect(res.status).toBe('failed');
    if (res.status === 'failed') expect(res.error.code).toBe('DAEMON_UNAVAILABLE');
  });

  it('surface bad JSONL frames to onError without breaking the stream', async () => {
    const { spawnFn, spawns } = makeSpawn();
    const onError = vi.fn();
    g = new JudgeGateway({
      python: 'py',
      daemonPath: 'daemon.py',
      spawnFn,
      onError,
    });
    const startP = g.start();
    spawns[0]!.emitLine({ event: 'ready' });
    await startP;
    // Push garbage.
    spawns[0]!.stdout.push('not-json\n');
    await new Promise((r) => setImmediate(r));
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/bad frame/));
    // Then push a valid response — gateway must still process it.
    const evalP = g.evaluate(req);
    const written = JSON.parse(spawns[0]!.writes[0]!.trim());
    spawns[0]!.emitLine({
      frame_id: written.frame_id,
      evaluation: {
        status: 'succeeded',
        result: {
          evaluation_id: 'ev-2',
          verdict: 'WARN',
          next_action: 'CONTINUE_WITH_LOG',
          confidence: 0.6,
          progress_score: 0.7,
          alignment_level: 2,
          reason_code: 'MINOR',
          evidence: [],
          directive: {
            action: 'CONTINUE_WITH_LOG',
            advance_plan: true,
            requires_human_review: false,
            target_step_id: null,
            instruction: '',
          },
        },
      },
    });
    const res = await evalP;
    expect(res.status).toBe('succeeded');
  });

  it('DEFAULT_TIMEOUT_MS is 120 seconds', () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(120_000);
  });
});

describe('buildEnv', () => {
  let saved: Record<string, string | undefined>;
  const keys = [
    'JUDGE_API_KEY',
    'JUDGE_BASE_URL',
    'JUDGE_MODEL',
    'OPENCLAW_API_KEY',
    'OPENCLAW_BASE_URL',
    'OPENCLAW_MODEL',
    'KIMI_API_KEY',
    'KIMI_BASE_URL',
  ];
  beforeEach(() => {
    saved = {};
    for (const k of keys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('caller-supplied JUDGE_* wins over legacy fallbacks', () => {
    process.env.OPENCLAW_API_KEY = 'openclaw';
    const env = buildEnv({ JUDGE_API_KEY: 'explicit' });
    expect(env.JUDGE_API_KEY).toBe('explicit');
  });
  it('falls back to OPENCLAW_* when JUDGE_* missing', () => {
    process.env.OPENCLAW_API_KEY = 'legacy';
    process.env.OPENCLAW_BASE_URL = 'https://legacy';
    process.env.OPENCLAW_MODEL = 'kimi-k2.6';
    const env = buildEnv(undefined);
    expect(env.JUDGE_API_KEY).toBe('legacy');
    expect(env.JUDGE_BASE_URL).toBe('https://legacy');
    expect(env.JUDGE_MODEL).toBe('kimi-k2.6');
  });
  it('KIMI_* fallback fills only what OPENCLAW_* did not', () => {
    process.env.KIMI_API_KEY = 'kimi-key';
    process.env.OPENCLAW_API_KEY = 'openclaw-key';
    const env = buildEnv(undefined);
    // OPENCLAW wins over KIMI (order in code: OPENCLAW first, KIMI last).
    expect(env.JUDGE_API_KEY).toBe('openclaw-key');
  });
  it('KIMI_* is used when OPENCLAW_* is unset', () => {
    process.env.KIMI_BASE_URL = 'https://kimi';
    const env = buildEnv(undefined);
    expect(env.JUDGE_BASE_URL).toBe('https://kimi');
  });
});
