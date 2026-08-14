import { describe, it, expect, vi } from 'vitest';
import type { PlanSession, PlanSessionSummary } from '@game-harness/shared';
import {
  createSessionHost,
  apply,
  name,
  inject,
  type SessionHostDeps,
} from '../src/index';

function stubDeps(overrides: Partial<SessionHostDeps> = {}): SessionHostDeps {
  return {
    startPlanSession: vi.fn(async () => {}),
    promptPlanCurrent: vi.fn(async () => {}),
    recordUserTurn: vi.fn(),
    listPersistedSessions: vi.fn(() => [] as PlanSessionSummary[]),
    loadPersistedSession: vi.fn(() => null as PlanSession | null),
    ...overrides,
  };
}

describe('createSessionHost', () => {
  it('startNewSession forwards to deps.startPlanSession', async () => {
    const deps = stubDeps();
    const s = createSessionHost(deps);
    await s.startNewSession('hello');
    expect(deps.startPlanSession).toHaveBeenCalledWith('hello');
  });

  it('promptCurrent forwards to deps.promptPlanCurrent', async () => {
    const deps = stubDeps();
    const s = createSessionHost(deps);
    await s.promptCurrent('follow-up');
    expect(deps.promptPlanCurrent).toHaveBeenCalledWith('follow-up');
  });

  it('appendUserTurn is synchronous and forwards agentId + text', () => {
    const deps = stubDeps();
    const s = createSessionHost(deps);
    s.appendUserTurn('scout', 'try again');
    expect(deps.recordUserTurn).toHaveBeenCalledWith('scout', 'try again');
  });

  it('listSessions returns deps.listPersistedSessions result verbatim', () => {
    const summaries: PlanSessionSummary[] = [
      { id: 's1', title: 'old', startedAt: 1, endedAt: 2 },
      { id: 's2', title: 'now', startedAt: 3, endedAt: null },
    ];
    const deps = stubDeps({ listPersistedSessions: () => summaries });
    const s = createSessionHost(deps);
    expect(s.listSessions()).toBe(summaries);
  });

  it('getSession forwards id and returns deps.loadPersistedSession result', () => {
    const session: PlanSession = {
      id: 's1',
      title: 'demo',
      startedAt: 1,
      endedAt: null,
      chats: {},
      steps: [],
      evaluations: [],
    };
    const deps = stubDeps({
      loadPersistedSession: (id) => (id === 's1' ? session : null),
    });
    const s = createSessionHost(deps);
    expect(s.getSession('s1')).toBe(session);
    expect(s.getSession('missing')).toBeNull();
  });
});

describe('plugin apply()', () => {
  function makeFakeCtx() {
    const ctx: Record<string, unknown> = {};
    return { ctx };
  }

  it('publishes ctx.gameHarness with the injected deps', async () => {
    const { ctx } = makeFakeCtx();
    const deps = stubDeps();
    apply(ctx as never, { deps });
    const service = ctx.gameHarness as ReturnType<typeof createSessionHost>;
    expect(service).toBeDefined();
    await service.startNewSession('x');
    expect(deps.startPlanSession).toHaveBeenCalledWith('x');
  });

  it('publishes a no-op fallback when deps are omitted', () => {
    const { ctx } = makeFakeCtx();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    apply(ctx as never, {});
    const service = ctx.gameHarness as ReturnType<typeof createSessionHost>;
    expect(service.listSessions()).toEqual([]);
    expect(service.getSession('anything')).toBeNull();
    // Calling appendUserTurn logs a warning ONCE — subsequent calls
    // are silent to avoid flooding logs.
    service.appendUserTurn('scout', 'x');
    service.appendUserTurn('scout', 'y');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('exposes correct plugin metadata', () => {
    expect(name).toBe('game-harness-session-host');
    expect(Array.isArray(inject)).toBe(true);
    expect(typeof apply).toBe('function');
  });
});
