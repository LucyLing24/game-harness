import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resolveConfig, resolveApiKey } from '../src/index';

// Snapshot + restore env vars so tests don't leak. Vitest reruns share
// one Node process, so any test that mutates process.env owes cleanup.

const envKeys = [
  'KIMI_API_KEY',
  'KIMI_BASE_URL',
  'OPENCLAW_API_KEY',
  'OPENCLAW_BASE_URL',
];
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const k of envKeys) {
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

describe('resolveConfig', () => {
  it('defaults to provider "kimi" and the public baseURL', () => {
    const r = resolveConfig({});
    expect(r.provider).toBe('kimi');
    expect(r.baseURL).toBe('https://apicz.boyuerichdata.com/v1');
    expect(r.apiKeyEnv).toBe('KIMI_API_KEY');
  });

  it('honors explicit config', () => {
    const r = resolveConfig({
      provider: 'kimi-corp',
      baseURL: 'https://internal.corp/v1',
      apiKeyEnv: 'CORP_KEY',
    });
    expect(r.provider).toBe('kimi-corp');
    expect(r.baseURL).toBe('https://internal.corp/v1');
    expect(r.apiKeyEnv).toBe('CORP_KEY');
  });

  it('falls back to OPENCLAW_BASE_URL when KIMI_BASE_URL is unset', () => {
    process.env.OPENCLAW_BASE_URL = 'https://legacy.example/v1';
    const r = resolveConfig({});
    expect(r.baseURL).toBe('https://legacy.example/v1');
  });

  it('prefers KIMI_BASE_URL over OPENCLAW_BASE_URL', () => {
    process.env.KIMI_BASE_URL = 'https://kimi.example/v1';
    process.env.OPENCLAW_BASE_URL = 'https://legacy.example/v1';
    const r = resolveConfig({});
    expect(r.baseURL).toBe('https://kimi.example/v1');
  });

  it('connection thunk returns a fresh snapshot each call', () => {
    const r = resolveConfig({});
    const a = r.connection();
    const b = r.connection();
    // Same values, but distinct objects — resolver called per operation.
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });

  it('produces empty defaults so no DeepSeek-specific wire fields leak', () => {
    // If defaults.thinking is set the serialize layer emits { thinking:
    // { type: ... } } on the wire, which kimi rejects. Empty defaults
    // is the whole reason this plugin can reuse DeepSeekAdapter.
    const r = resolveConfig({});
    const conn = r.connection();
    expect(conn.defaults).toEqual({});
  });

  it('ships a sensible model catalog by default', () => {
    const conn = resolveConfig({}).connection();
    expect(conn.models.length).toBeGreaterThan(0);
    expect(conn.models[0]!.id).toMatch(/kimi/i);
  });

  it('per-request retry policy is normal-mode with jitter', () => {
    const conn = resolveConfig({}).connection();
    expect(conn.retryPolicy.mode).toBe('normal');
    expect(conn.retryPolicy.backoff.jitterRatio).toBeGreaterThan(0);
  });
});

describe('resolveApiKey', () => {
  it('reads the primary env var when set', () => {
    process.env.KIMI_API_KEY = 'primary-key';
    expect(resolveApiKey('KIMI_API_KEY')).toBe('primary-key');
  });

  it('falls back to OPENCLAW_API_KEY when the primary is unset', () => {
    process.env.OPENCLAW_API_KEY = 'legacy-key';
    expect(resolveApiKey('KIMI_API_KEY')).toBe('legacy-key');
  });

  it('prefers primary over legacy when both are set', () => {
    process.env.KIMI_API_KEY = 'primary';
    process.env.OPENCLAW_API_KEY = 'legacy';
    expect(resolveApiKey('KIMI_API_KEY')).toBe('primary');
  });

  it('throws MISSING_CREDENTIAL when nothing is set', () => {
    expect(() => resolveApiKey('KIMI_API_KEY')).toThrow(/MISSING_CREDENTIAL/);
  });

  it('respects a custom apiKeyEnv name', () => {
    process.env.CORP_KIMI = 'corp-token';
    expect(resolveApiKey('CORP_KIMI')).toBe('corp-token');
  });

  it('treats empty string as absent', () => {
    process.env.KIMI_API_KEY = '';
    process.env.OPENCLAW_API_KEY = 'legacy';
    expect(resolveApiKey('KIMI_API_KEY')).toBe('legacy');
  });
});

describe('plugin metadata', () => {
  it('advertises the correct name + inject', async () => {
    const mod = await import('../src/index');
    expect(mod.name).toBe('llm-kimi');
    expect(mod.inject).toContain('llm');
    expect(typeof mod.apply).toBe('function');
  });
});
