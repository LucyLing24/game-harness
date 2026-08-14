import { describe, it, expect, vi } from 'vitest';
import type { MapProjectedEvent } from '@game-harness/shared';
import { apply, executeMapGenerate, name, inject } from '../src/plugin';

describe('map-generator plugin metadata', () => {
  it('exposes correct plugin identity', () => {
    expect(name).toBe('game-harness-tool-map-generator');
    expect(inject).toContain('tools');
    expect(typeof apply).toBe('function');
  });
});

describe('executeMapGenerate (tool body)', () => {
  it('solves a simple linear route into a valid projection', () => {
    const r = executeMapGenerate({
      route: {
        title: 'Multi-agent intro',
        steps: [
          { id: 's1', title: 'Find', owner: 'scout', dependsOn: [] },
          { id: 's2', title: 'Draft', owner: 'writer', dependsOn: ['s1'] },
          { id: 's3', title: 'Review', owner: 'reviewer', dependsOn: ['s2'] },
          { id: 's4', title: 'Publish', owner: 'publisher', dependsOn: ['s3'] },
        ],
      },
    });
    expect(r.tiles).toHaveLength(4);
    expect(r.edges).toHaveLength(3);
    expect(r.legend).toContain('Multi-agent intro');
    // Publisher tail should land Phase 5.
    expect(r.tiles.find((t) => t.id === 's4')!.phase).toBe(5);
  });
  it('handles empty routes gracefully', () => {
    const r = executeMapGenerate({ route: { title: 'empty', steps: [] } });
    expect(r.tiles).toEqual([]);
    expect(r.edges).toEqual([]);
  });
});

describe('cordis apply()', () => {
  // Minimal cordis mock: capture registered tool definition + service
  // side-effects. We don't boot real cordis (that requires spinning up
  // dsh-agent + session), but we exercise the exact code path the tool
  // registration takes.

  function makeFakeCtx() {
    const registered: unknown[] = [];
    const effectDisposers: Array<() => void> = [];
    const ctx = {
      tools: {
        register(def: unknown) {
          registered.push(def);
          return () => {
            /* disposer */
          };
        },
      },
      effect(cb: () => (() => void) | void) {
        const disposer = cb();
        if (disposer) effectDisposers.push(disposer);
      },
    };
    return { ctx, registered, effectDisposers };
  }

  it('registers exactly one tool with default name map_generate', () => {
    const { ctx, registered } = makeFakeCtx();
    apply(ctx as never);
    expect(registered).toHaveLength(1);
    const def = registered[0] as { name: string; description: string };
    expect(def.name).toBe('map_generate');
    expect(def.description).toMatch(/route|六边形/i);
  });

  it('honours config.toolName override', () => {
    const { ctx, registered } = makeFakeCtx();
    apply(ctx as never, { toolName: 'draw_map' });
    const def = registered[0] as { name: string };
    expect(def.name).toBe('draw_map');
  });

  it('tool.execute() fires the emit hook when emitSessionEvent true', async () => {
    const { ctx, registered } = makeFakeCtx();
    const captured: MapProjectedEvent[] = [];
    apply(ctx as never, {
      emitSessionEvent: true,
      emit: (e) => captured.push(e),
    });
    const def = registered[0] as {
      execute: (
        args: unknown,
        exec: unknown,
      ) => Promise<unknown>;
    };
    const result = (await def.execute(
      {
        route: {
          title: 't',
          steps: [{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }],
        },
      },
      { signal: new AbortController().signal },
    )) as { tiles: unknown[]; edges: unknown[]; legend: string };
    expect(result.tiles).toHaveLength(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.type).toBe('map/projected');
    expect(captured[0]!.routeTitle).toBe('t');
    expect(captured[0]!.tiles).toHaveLength(1);
    expect(captured[0]!.emittedAt).toBeGreaterThan(0);
  });

  it('suppresses emit when emitSessionEvent false', async () => {
    const { ctx, registered } = makeFakeCtx();
    const emit = vi.fn();
    apply(ctx as never, { emitSessionEvent: false, emit });
    const def = registered[0] as {
      execute: (a: unknown, e: unknown) => Promise<unknown>;
    };
    await def.execute(
      {
        route: {
          title: 't',
          steps: [{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }],
        },
      },
      { signal: new AbortController().signal },
    );
    expect(emit).not.toHaveBeenCalled();
  });

  it('render() summarises the projection as a text block', async () => {
    const { ctx, registered } = makeFakeCtx();
    apply(ctx as never);
    const def = registered[0] as {
      execute: (a: unknown, e: unknown) => Promise<unknown>;
      output: {
        render: (args: unknown, value: unknown) => Array<{ type: string; text: string }>;
      };
    };
    const args = {
      route: {
        title: 'demo',
        steps: [
          { id: 's1', title: 'A', owner: 'scout', dependsOn: [] },
          { id: 's2', title: 'B', owner: 'writer', dependsOn: ['s1'] },
        ],
      },
    };
    const value = await def.execute(args, { signal: new AbortController().signal });
    const rendered = def.output.render(args, value);
    expect(rendered[0]!.type).toBe('text');
    expect(rendered[0]!.text).toMatch(/Map projected · 2 tiles/);
    expect(rendered[0]!.text).toMatch(/demo/);
  });
});
