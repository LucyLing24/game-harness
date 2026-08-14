// JudgeGateway
//
// Long-lived JSONL client to the Python judge_daemon.py. This is a
// nearly verbatim port of apps/bridge/src/judge/gateway.ts — the only
// meaningful changes:
//   • spawn is dependency-injected so tests can substitute a fake child
//   • no auto-start in constructor; the cordis plugin calls .start()
//   • dispose/stop is idempotent
//
// The daemon's wire protocol is unchanged: one JSONL frame in / one
// JSONL frame out per evaluate, correlated by frame_id.

import {
  spawn as realSpawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import type {
  JudgeEvaluationRequest,
  JudgeEvaluationResponse,
} from './types.js';

export interface JudgeGatewayOptions {
  python: string;
  daemonPath: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  onReady?: (info: { model?: string; baseUrl?: string }) => void;
  onError?: (msg: string) => void;
  /** Milliseconds to wait before respawn after a daemon exit. Default 1000. */
  restartDelayMs?: number;
  /** Dependency-injectable spawn (tests substitute). Default is node:child_process spawn. */
  spawnFn?: typeof realSpawn;
}

interface PendingFrame {
  resolve: (r: JudgeEvaluationResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

export const DEFAULT_TIMEOUT_MS = 120_000;

export class JudgeGateway {
  private child: ChildProcessWithoutNullStreams | null = null;
  private lines: ReadlineInterface | null = null;
  private ready = false;
  private readyPromise: Promise<void> | null = null;
  private readyResolve: (() => void) | null = null;
  private pending = new Map<string, PendingFrame>();
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private startupModel: string | undefined;
  private startupBaseUrl: string | undefined;

  constructor(private readonly opts: JudgeGatewayOptions) {}

  async start(): Promise<void> {
    this.spawnChild();
    // 5s soft-wait for daemon ready; do NOT reject if it takes longer —
    // in-flight evaluate() calls will just settle to `failed` with
    // DAEMON_UNAVAILABLE until the daemon comes up.
    await Promise.race([
      this.readyPromise ?? Promise.resolve(),
      new Promise<void>((r) => setTimeout(r, 5_000)),
    ]);
  }

  isReady(): boolean {
    return this.ready;
  }

  getStartupInfo(): { model?: string; baseUrl?: string } {
    return { model: this.startupModel, baseUrl: this.startupBaseUrl };
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.rejectAllPending(new Error('gateway stopped'));
    if (this.child) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        /* already dead */
      }
      this.child = null;
    }
  }

  evaluate(request: JudgeEvaluationRequest): Promise<JudgeEvaluationResponse> {
    const frameId = randomUUID();
    const timeoutMs = this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise((resolve) => {
      if (!this.child || !this.child.stdin.writable) {
        resolve(failed('DAEMON_UNAVAILABLE', 'judge daemon is not running'));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(frameId);
        resolve(failed('MODEL_TIMEOUT', `no response within ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(frameId, { resolve, timer });
      const payload = JSON.stringify({ frame_id: frameId, evaluation: request });
      this.child.stdin.write(payload + '\n', (err) => {
        if (!err) return;
        const pending = this.pending.get(frameId);
        if (pending) {
          this.pending.delete(frameId);
          clearTimeout(pending.timer);
          resolve(failed('DAEMON_WRITE_FAILED', err.message));
        }
      });
    });
  }

  private spawnChild(): void {
    if (this.stopped) return;

    this.ready = false;
    this.readyPromise = new Promise<void>((resolve) => {
      this.readyResolve = resolve;
    });

    const spawnFn = this.opts.spawnFn ?? realSpawn;
    const child = spawnFn(this.opts.python, ['-u', this.opts.daemonPath], {
      cwd: this.opts.cwd,
      env: this.opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;
    this.child = child;

    child.stderr.on('data', (buf: Buffer) => {
      const msg = buf.toString('utf8').trim();
      if (msg) this.opts.onError?.(`[judge stderr] ${msg}`);
    });

    this.lines = createInterface({ input: child.stdout });
    this.lines.on('line', (line) => this.handleLine(line));

    child.on('exit', (code) => {
      this.opts.onError?.(`[judge] daemon exited (code=${code})`);
      this.child = null;
      this.lines = null;
      this.ready = false;
      this.rejectAllPending(new Error(`judge daemon exited (code=${code})`));
      if (!this.stopped) {
        this.restartTimer = setTimeout(
          () => this.spawnChild(),
          this.opts.restartDelayMs ?? 1000,
        );
      }
    });
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(line);
    } catch (err) {
      this.opts.onError?.(`[judge] bad frame: ${(err as Error).message}`);
      return;
    }

    if (frame.event === 'ready') {
      this.ready = true;
      this.startupModel = frame.model as string | undefined;
      this.startupBaseUrl = frame.base_url as string | undefined;
      this.opts.onReady?.({
        model: this.startupModel,
        baseUrl: this.startupBaseUrl,
      });
      this.readyResolve?.();
      return;
    }
    if (frame.event === 'fatal') {
      this.opts.onError?.(`[judge] fatal: ${frame.message as string}`);
      return;
    }

    const frameId = typeof frame.frame_id === 'string' ? frame.frame_id : '';
    if (!frameId) {
      this.opts.onError?.('[judge] response missing frame_id');
      return;
    }
    const pending = this.pending.get(frameId);
    if (!pending) return;
    this.pending.delete(frameId);
    clearTimeout(pending.timer);

    if (frame.error) {
      const err = frame.error as { code: string; message: string };
      pending.resolve(failed(err.code, err.message, false));
      return;
    }

    const evaluation = frame.evaluation as Record<string, unknown> | undefined;
    if (!evaluation) {
      pending.resolve(failed('INVALID_FRAME', 'daemon response missing evaluation', false));
      return;
    }
    pending.resolve(evaluation as unknown as JudgeEvaluationResponse);
  }

  private rejectAllPending(err: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve(failed('DAEMON_UNAVAILABLE', err.message));
      this.pending.delete(id);
    }
  }
}

function failed(
  code: string,
  message: string,
  retryable = true,
): JudgeEvaluationResponse {
  return { status: 'failed', error: { code, message, retryable } };
}
