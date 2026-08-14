/**
 * kimi LlmAdapter plugin.
 *
 * kimi's public endpoint speaks OpenAI-compatible chat/completions SSE —
 * the exact wire dialect `@deepseek-ai/dsh-llm-deepseek`'s DeepSeekAdapter
 * was built for (the header of that package's types file literally
 * calls itself "DeepSeek (OpenAI-compatible)"). We therefore REUSE the
 * DeepSeekAdapter class instead of writing a second SSE state machine,
 * and register it under a fresh provider route (default: `kimi`).
 *
 * DeepSeek-specific wire fields (`thinking`, `reasoning_effort`) are
 * opt-in on the adapter side — we pass an empty defaults object, so the
 * wire request degrades to plain OpenAI shape that kimi accepts as-is.
 *
 * @module @game-harness/dsh-plugin-llm-kimi
 */

import type { Context } from '@deepseek-ai/cordis';
import type { ResolvedRetryPolicy } from '@deepseek-ai/dsh-llm';
import type {
  DeepSeekCatalogModel,
  DeepSeekConnectionOptions,
} from '@deepseek-ai/dsh-llm-deepseek';
import {
  DeepSeekAdapter,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
} from '@deepseek-ai/dsh-llm-deepseek';
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id';

export const name = 'llm-kimi';
export const inject = ['llm'];

// ─── Config schema ────────────────────────────────────────────────

export interface Config {
  /** Provider route name registered with `ctx.llm`. Defaults to `kimi`. */
  provider?: string;
  /**
   * OpenAI-compatible chat/completions endpoint base. Defaults to the
   * public kimi gateway; can be overridden per-deployment.
   */
  baseURL?: string;
  /**
   * Name of the environment variable holding the bearer token.
   * Defaults to `KIMI_API_KEY`. If unset we also try `OPENCLAW_API_KEY`
   * for backward compatibility with the old bridge's config.
   */
  apiKeyEnv?: string;
  /**
   * Advisory catalog exposed via `ctx.llm.listModels(provider)`.
   * Requests remain unrestricted; unlisted ids pass through.
   * Defaults to `[{ id: 'kimi-k2.6', name: 'Kimi K2.6' }]`.
   */
  models?: DeepSeekCatalogModel[];
  /** Default per-request output cap. Defaults to 256000. */
  maxTokens?: number;
  /** Fallback context capacity when no model entry declares one. Defaults to 1000000. */
  defaultContextWindow?: number;
  /** Idle timeout on each stream read. Defaults to 5 minutes. */
  streamIdleTimeoutMs?: number;
  /** Optional retry policy override. */
  retryPolicy?: ResolvedRetryPolicy;
}

const DEFAULT_MODELS: DeepSeekCatalogModel[] = [
  { id: 'kimi-k2.6', name: 'Kimi K2.6' },
];

const DEFAULT_RETRY: ResolvedRetryPolicy = {
  mode: 'normal',
  backoff: {
    initialDelayMs: 500,
    maxDelayMs: 10_000,
    jitterRatio: 0.1,
    maxAttempts: 3,
  },
};

// ─── Resolvers exported for testing ───────────────────────────────
// The plugin body composes these into DeepSeekAdapter; unit tests
// exercise them in isolation.

export function resolveConfig(config: Config = {}): {
  provider: string;
  baseURL: string;
  apiKeyEnv: string;
  connection: () => DeepSeekConnectionOptions;
} {
  const provider = config.provider ?? 'kimi';
  const baseURL =
    config.baseURL ??
    process.env.KIMI_BASE_URL ??
    process.env.OPENCLAW_BASE_URL ??
    'https://apicz.boyuerichdata.com/v1';
  const apiKeyEnv = config.apiKeyEnv ?? 'KIMI_API_KEY';
  const models = config.models ?? DEFAULT_MODELS;
  const retryPolicy: ResolvedRetryPolicy = config.retryPolicy ?? DEFAULT_RETRY;

  const connection = (): DeepSeekConnectionOptions => ({
    baseURL,
    // CredentialRef shape from dsh-credentials — an env-var name reference,
    // resolved per-request through ctx.credentials in real DSH boot; here
    // we pass a plain marker and settle resolution inside resolveApiKey.
    apiKeyEnv: { env: apiKeyEnv } as unknown as DeepSeekConnectionOptions['apiKeyEnv'],
    // Empty defaults → wire request omits `thinking` / `reasoning_effort`
    // → payload degrades to plain OpenAI chat/completions.
    defaults: {},
    maxTokens: config.maxTokens ?? DEFAULT_MAX_TOKENS,
    defaultContextWindow: config.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW,
    models,
    streamIdleTimeoutMs: config.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    retryPolicy,
  });

  return { provider, baseURL, apiKeyEnv, connection };
}

/**
 * Resolve the bearer token. Priority: `<apiKeyEnv>` (per plugin config)
 * → `OPENCLAW_API_KEY` (legacy fallback so the current .env still works)
 * → throw.
 */
export function resolveApiKey(apiKeyEnv: string): string {
  const primary = process.env[apiKeyEnv];
  if (primary && primary.length > 0) return primary;
  const legacy = process.env.OPENCLAW_API_KEY;
  if (legacy && legacy.length > 0) return legacy;
  throw new Error(
    `MISSING_CREDENTIAL: neither ${apiKeyEnv} nor OPENCLAW_API_KEY is set`,
  );
}

// ─── Plugin entry ─────────────────────────────────────────────────

export function apply(ctx: Context, config: Config = {}): void {
  const resolved = resolveConfig(config);
  const adapter = new DeepSeekAdapter({
    options: resolved.connection,
    resolveApiKey: async () => resolveApiKey(resolved.apiKeyEnv),
    resolveUserId: () => getOrCreateAnonymousUserId(),
  });
  // Register + auto-dispose with the plugin's fiber.
  ctx.effect(() => ctx.llm.registerAdapter([resolved.provider], adapter));
}

apply.inject = inject;
export default apply;
