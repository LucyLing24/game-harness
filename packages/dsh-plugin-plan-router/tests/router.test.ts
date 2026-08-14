import { describe, it, expect, vi } from 'vitest';
import { validateRoute, apply, name, inject } from '../src/index';
import type { RouteUpdatedEvent } from '@game-harness/dsh-events';

describe('validateRoute', () => {
  const good = () => ({
    title: 'demo',
    steps: [
      { id: 's1', title: 'Find', owner: 'scout', dependsOn: [] },
      { id: 's2', title: 'Draft', owner: 'writer', dependsOn: ['s1'] },
      { id: 's3', title: 'Review', owner: 'reviewer', dependsOn: ['s2'] },
    ],
  });

  it('accepts a valid linear plan', () => {
    const r = validateRoute(good());
    expect(r.title).toBe('demo');
    expect(r.steps).toHaveLength(3);
    expect(r.steps.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
  });
  it('rejects empty title', () => {
    expect(() => validateRoute({ ...good(), title: '' })).toThrow(/title/);
    expect(() => validateRoute({ ...good(), title: '   ' })).toThrow(/title/);
  });
  it('rejects empty steps', () => {
    expect(() => validateRoute({ title: 'x', steps: [] })).toThrow(/non-empty/);
  });
  it('rejects unknown owner', () => {
    const bad = good();
    bad.steps[0]!.owner = 'chef';
    expect(() => validateRoute(bad)).toThrow(/unknown owner "chef"/);
  });
  it('rejects duplicate step id', () => {
    const bad = good();
    bad.steps[1]!.id = 's1';
    expect(() => validateRoute(bad)).toThrow(/duplicate step id/);
  });
  it('rejects forward dependsOn (implies cycle / bad topo order)', () => {
    const bad = {
      title: 'x',
      steps: [
        { id: 's1', title: 'A', owner: 'scout', dependsOn: ['s2'] },
        { id: 's2', title: 'B', owner: 'writer', dependsOn: [] },
      ],
    };
    expect(() => validateRoute(bad)).toThrow(/forward id/);
  });
  it('rejects unknown dependsOn', () => {
    const bad = {
      title: 'x',
      steps: [
        { id: 's1', title: 'A', owner: 'scout', dependsOn: ['sX'] },
      ],
    };
    expect(() => validateRoute(bad)).toThrow(/unknown or forward id/);
  });
  it('rejects plans exceeding maxSteps', () => {
    const steps = Array.from({ length: 20 }, (_, i) => ({
      id: `s${i}`,
      title: `S${i}`,
      owner: 'scout',
      dependsOn: [] as string[],
    }));
    expect(() => validateRoute({ title: 'x', steps }, 12)).toThrow(/too many steps/);
  });
  it('preserves description when supplied', () => {
    const r = validateRoute({
      title: 'x',
      steps: [
        {
          id: 's1',
          title: 'A',
          owner: 'scout',
          description: 'Look for 3 papers about X.',
          dependsOn: [],
        },
      ],
    });
    expect(r.steps[0]!.description).toBe('Look for 3 papers about X.');
  });
  it('accepts all 7 executor personae as owners', () => {
    const owners = ['scout', 'writer', 'coder', 'designer', 'analyst', 'reviewer', 'publisher'];
    for (const owner of owners) {
      const r = validateRoute({
        title: `plan-${owner}`,
        steps: [{ id: 's1', title: 'x', owner, dependsOn: [] }],
      });
      expect(r.steps[0]!.owner).toBe(owner);
    }
  });
  it('does NOT accept planner as owner (planner is root, not spawnable)', () => {
    const bad = {
      title: 'x',
      steps: [{ id: 's1', title: 'A', owner: 'planner', dependsOn: [] }],
    };
    expect(() => validateRoute(bad)).toThrow(/unknown owner "planner"/);
  });
});

describe('plugin metadata + apply', () => {
  it('exposes name + inject', () => {
    expect(name).toBe('game-harness-plan-router');
    expect(inject).toContain('tools');
  });

  function makeFakeCtx() {
    const registered: unknown[] = [];
    return {
      registered,
      ctx: {
        tools: {
          register(def: unknown) {
            registered.push(def);
            return () => {};
          },
        },
        effect(cb: () => (() => void) | void) {
          const d = cb();
          if (d) void d;
        },
      },
    };
  }

  it('registers exactly one tool with default name route_plan', () => {
    const { ctx, registered } = makeFakeCtx();
    apply(ctx as never);
    expect(registered).toHaveLength(1);
    expect((registered[0] as { name: string }).name).toBe('route_plan');
  });

  it('emit hook fires with a valid payload on successful call', async () => {
    const { ctx, registered } = makeFakeCtx();
    const captured: RouteUpdatedEvent[] = [];
    apply(ctx as never, { emit: (e) => captured.push(e) });
    const def = registered[0] as {
      execute: (a: unknown, e: unknown) => Promise<unknown>;
    };
    const result = await def.execute(
      {
        title: 'demo',
        steps: [
          { id: 's1', title: 'A', owner: 'scout', dependsOn: [] },
          { id: 's2', title: 'B', owner: 'writer', dependsOn: ['s1'] },
        ],
      },
      { signal: new AbortController().signal },
    );
    expect(captured).toHaveLength(1);
    expect(captured[0]!.type).toBe('route/updated');
    expect(captured[0]!.title).toBe('demo');
    expect(captured[0]!.steps).toHaveLength(2);
    expect(captured[0]!.emittedAt).toBeGreaterThan(0);
    expect((result as { stepCount: number }).stepCount).toBe(2);
  });

  it('emit hook does NOT fire on validation failure — throw propagates', async () => {
    const { ctx, registered } = makeFakeCtx();
    const emit = vi.fn();
    apply(ctx as never, { emit });
    const def = registered[0] as {
      execute: (a: unknown, e: unknown) => Promise<unknown>;
    };
    await expect(
      def.execute(
        { title: '', steps: [] },
        { signal: new AbortController().signal },
      ),
    ).rejects.toThrow(/title/);
    expect(emit).not.toHaveBeenCalled();
  });
});
