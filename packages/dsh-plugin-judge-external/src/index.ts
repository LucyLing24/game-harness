/**
 * Judge external plugin.
 *
 * Owns the Python judge_daemon.py lifecycle and exposes a single
 * cordis service `ctx.judge` with an `evaluate(request)` API. The
 * executor plugin calls it after each sub-agent step; the plan-observer
 * calls it once per submitted plan. Neither concern lives here.
 *
 * Auto-restart: if the daemon exits (crash, OOM, upstream error), we
 * respawn after `restartDelayMs` (default 1s). In-flight evaluate()
 * calls settle to `failed { code: 'DAEMON_UNAVAILABLE' }` and are the
 * caller's decision to retry.
 *
 * Environment forwarding: JUDGE_API_KEY / JUDGE_BASE_URL / JUDGE_MODEL
 * flow to the child; when unset, KIMI_API_KEY / KIMI_BASE_URL fill in
 * so a runtime that only configures the LLM adapter still boots.
 *
 * @module @game-harness/dsh-plugin-judge-external
 */

import { resolve as resolvePath } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { JudgeGateway } from './gateway.js';
import type {
  JudgeEvaluationRequest,
  JudgeEvaluationResponse,
  JudgeService,
} from './types.js';

export type {
  JudgeEvaluationRequest,
  JudgeEvaluationResponse,
  JudgeEvaluationSuccess,
  JudgeEvaluationFailure,
  JudgeService,
} from './types.js';
export { JudgeGateway, DEFAULT_TIMEOUT_MS } from './gateway.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    judge: JudgeService;
  }
}

export const name = 'game-harness-judge-external';
export const inject: string[] = [];

// ─── Config ───────────────────────────────────────────────────────

export interface Config {
  /**
   * Path to the Python interpreter that has judge_agent installed
   * (venv Python — never the system one). Absolute or resolved
   * relative to the invoking cwd.
   */
  python: string;
  /** Path to judge_daemon.py. */
  daemonPath: string;
  /** Working directory for the daemon process. Defaults to daemonPath's dir. */
  cwd?: string;
  /**
   * Additional env forwarded to the child. `process.env` is the base;
   * these override, and legacy fallbacks are applied on top.
   */
  env?: Record<string, string>;
  /** Response timeout per evaluate call. Default 120s. */
  timeoutMs?: number;
  /** Restart delay after daemon exit. Default 1000ms. */
  restartDelayMs?: number;
}

// ─── Plugin ───────────────────────────────────────────────────────

export function apply(ctx: Context, config: Config): void {
  const env = buildEnv(config.env);
  const gateway = new JudgeGateway({
    python: resolvePath(config.python),
    daemonPath: resolvePath(config.daemonPath),
    cwd: config.cwd ?? undefined,
    env,
    timeoutMs: config.timeoutMs,
    restartDelayMs: config.restartDelayMs,
    onReady: (info) => {
      // eslint-disable-next-line no-console
      console.log(
        `[judge] daemon ready · model=${info.model ?? '?'} · baseUrl=${info.baseUrl ?? '?'}`,
      );
    },
    onError: (msg) => {
      // eslint-disable-next-line no-console
      console.warn(msg);
    },
  });

  // Start (fire-and-forget) and expose the service. We don't await
  // start() here so cordis apply() returns quickly; the daemon's
  // ready state is observable via ctx.judge.isReady().
  void gateway.start();

  const service: JudgeService = {
    evaluate: (request: JudgeEvaluationRequest): Promise<JudgeEvaluationResponse> =>
      gateway.evaluate(request),
    isReady: () => gateway.isReady(),
    getStartupInfo: () => gateway.getStartupInfo(),
  };
  ctx.reflect.provide('judge', service);

  // Tie daemon lifetime to plugin scope.
  ctx.effect(() => () => {
    void gateway.stop();
  });
}

apply.inject = inject;
export default apply;

// ─── Env plumbing ─────────────────────────────────────────────────
// Judge daemon needs JUDGE_API_KEY / JUDGE_BASE_URL / JUDGE_MODEL. We
// forward whatever the caller provides via cordis.yml config first,
// then fall back to the KIMI_* pair when a deployment sets only those.

export function buildEnv(
  extra: Record<string, string> | undefined,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(extra ?? {}) };
  if (!env.JUDGE_API_KEY && env.KIMI_API_KEY) env.JUDGE_API_KEY = env.KIMI_API_KEY;
  if (!env.JUDGE_BASE_URL && env.KIMI_BASE_URL) env.JUDGE_BASE_URL = env.KIMI_BASE_URL;
  // Fallback JUDGE_MODEL to match the agent-default-model config (kimi-k2.6)
  // so judge uses the same model as the agents it evaluates
  if (!env.JUDGE_MODEL && env.KIMI_API_KEY) env.JUDGE_MODEL = 'kimi-k2.6';
  return env;
}
