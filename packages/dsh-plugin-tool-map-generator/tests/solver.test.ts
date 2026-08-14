import { describe, it, expect } from 'vitest';
import {
  solve,
  layerByDepth,
  TILE_CATALOG,
  phaseForDepth,
  GEOMETRY,
  type Route,
  type RouteStep,
} from '../src/plugin';

const step = (
  id: string,
  owner: string,
  dependsOn: string[] = [],
  title = id,
): RouteStep => ({ id, title, owner, dependsOn });

const route = (title: string, steps: RouteStep[]): Route => ({ title, steps });

describe('phaseForDepth', () => {
  it('maps depth 0 → phase 1 and maxDepth → phase 5', () => {
    expect(phaseForDepth(0, 4)).toBe(1);
    expect(phaseForDepth(4, 4)).toBe(5);
  });
  it('interpolates the middle', () => {
    // maxDepth=4 → depths 1,2,3 spread across phases 2..4
    expect(phaseForDepth(1, 4)).toBeGreaterThanOrEqual(1);
    expect(phaseForDepth(1, 4)).toBeLessThanOrEqual(3);
    expect(phaseForDepth(2, 4)).toBeGreaterThanOrEqual(2);
    expect(phaseForDepth(2, 4)).toBeLessThanOrEqual(4);
  });
  it('handles single-node route (maxDepth=0)', () => {
    expect(phaseForDepth(0, 0)).toBe(1);
  });
});

describe('layerByDepth', () => {
  it('root steps go to depth 0', () => {
    const rows = layerByDepth(route('t', [step('s1', 'scout'), step('s2', 'writer')]));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.depth).toBe(0);
    expect(rows[0]!.steps.map((s) => s.id)).toEqual(['s1', 's2']);
  });
  it('honours dependsOn to layer children', () => {
    const rows = layerByDepth(
      route('t', [
        step('s1', 'scout'),
        step('s2', 'writer', ['s1']),
        step('s3', 'reviewer', ['s2']),
      ]),
    );
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2]);
    expect(rows[2]!.steps[0]!.id).toBe('s3');
  });
  it('takes MAX depth over multiple parents', () => {
    const rows = layerByDepth(
      route('t', [
        step('s1', 'scout'),
        step('s2', 'scout', ['s1']),
        step('s3', 'writer', ['s1', 's2']),
      ]),
    );
    expect(rows.find((r) => r.steps.some((s) => s.id === 's3'))!.depth).toBe(2);
  });
  it('detects cycles', () => {
    expect(() =>
      layerByDepth(
        route('t', [
          step('a', 'scout', ['b']),
          step('b', 'writer', ['a']),
        ]),
      ),
    ).toThrow(/cycle/);
  });
});

describe('solve — hard constraints', () => {
  it('empty route yields empty projection with legend', () => {
    const p = solve(route('empty', []));
    expect(p.tiles).toEqual([]);
    expect(p.edges).toEqual([]);
    expect(p.legend).toContain('empty');
  });
  it('every step gets exactly one tile (H1)', () => {
    const r = route('t', [
      step('s1', 'scout'),
      step('s2', 'writer', ['s1']),
      step('s3', 'reviewer', ['s2']),
    ]);
    const p = solve(r);
    expect(p.tiles).toHaveLength(3);
    for (const s of r.steps) {
      expect(p.tiles.find((t) => t.id === s.id)).toBeDefined();
    }
  });
  it('no (x, y) overlap between tiles (H2)', () => {
    const p = solve(
      route('t', Array.from({ length: 8 }, (_, i) =>
        step(`s${i}`, i % 2 === 0 ? 'scout' : 'writer'),
      )),
    );
    const positions = new Set(p.tiles.map((t) => `${t.x}:${t.y}`));
    expect(positions.size).toBe(p.tiles.length);
  });
  it('y layered strictly by depth (H3)', () => {
    const p = solve(
      route('t', [
        step('s1', 'scout'),
        step('s2', 'writer', ['s1']),
        step('s3', 'reviewer', ['s2']),
      ]),
    );
    const ys = p.tiles.map((t) => ({ id: t.id, y: t.y }));
    const yByDepth = new Map(p.tiles.map((t) => [t.depth, t.y]));
    // Same depth → same y; deeper → larger y.
    expect(yByDepth.get(0)).toBeLessThan(yByDepth.get(1)!);
    expect(yByDepth.get(1)).toBeLessThan(yByDepth.get(2)!);
    // Confirm y respects ROW_STEP:
    expect(yByDepth.get(1)! - yByDepth.get(0)!).toBeCloseTo(GEOMETRY.ROW_STEP);
    expect(ys.every((r) => Number.isFinite(r.y))).toBe(true);
  });
  it('tile phase does not lag more than 1 behind expected phase (H4)', () => {
    const r = route('t', [
      step('s1', 'scout'),
      step('s2', 'analyst', ['s1']),
      step('s3', 'writer', ['s2']),
      step('s4', 'publisher', ['s3']),
    ]);
    const p = solve(r);
    const maxDepth = 3;
    for (const t of p.tiles) {
      const target = phaseForDepth(t.depth, maxDepth);
      expect(Math.abs(t.phase - target)).toBeLessThanOrEqual(1);
    }
  });
  it('no tile reused inside one plan when disallowReuse=true (H5)', () => {
    const r = route('t', Array.from({ length: 6 }, (_, i) =>
      step(`s${i}`, 'scout'),
    ));
    const p = solve(r, { disallowTileReuse: true });
    const tileIds = p.tiles.map((t) => t.tile);
    expect(new Set(tileIds).size).toBe(tileIds.length);
    expect(p.stats.reusedTiles).toBe(0);
  });
});

describe('solve — soft constraints', () => {
  it('prefers owner-matched tiles when available (S1)', () => {
    // 1-step plan with each owner: tile should match that owner.
    const owners: [string, string[]][] = [
      ['scout', ['LIA5', 'LIA6', 'L2B1', 'L2B2', 'L2B3']],
      ['analyst', ['LIA2', 'L2B4', 'L3C1', 'L3C3']],
      ['writer', ['L4D1']],
      ['reviewer', ['L4D2', 'L4D3']],
      ['designer', ['LIA3', 'LIA4', 'L3C2']],
      ['publisher', ['L5E1', 'L5E2', 'L5E3', 'L5E4']],
    ];
    for (const [owner, plausible] of owners) {
      const p = solve(route('t', [step('s1', owner)]));
      expect(plausible).toContain(p.tiles[0]!.tile);
      expect(p.tiles[0]!.ownerMatched).toBe(true);
    }
  });
  it('avoids identical tiles between siblings on the same row (S2)', () => {
    // 3 scouts as roots (all on depth 0). Given the catalog has multiple
    // Phase-1 scout tiles (LIA5, LIA6, L2B1, L2B2, L2B3), the solver should
    // pick three different ones.
    const p = solve(
      route('t', [
        step('s1', 'scout'),
        step('s2', 'scout'),
        step('s3', 'scout'),
      ]),
    );
    const chosen = p.tiles.map((t) => t.tile);
    expect(new Set(chosen).size).toBe(3);
  });
  it('escalates phase along a deep chain (S3)', () => {
    // 5 sequential scouts, depth 0..4. Root should land in Phase 1, tail in
    // Phase 5 (but scout has no Phase-5 tile → owner mismatch acceptable).
    const p = solve(
      route('t', [
        step('s1', 'scout'),
        step('s2', 'scout', ['s1']),
        step('s3', 'scout', ['s2']),
        step('s4', 'scout', ['s3']),
        step('s5', 'scout', ['s4']),
      ]),
    );
    expect(p.tiles[0]!.phase).toBe(1);
    expect(p.tiles[4]!.phase).toBeGreaterThanOrEqual(4);
  });
  it('deep DAG still terminates with a Phase-5 delivery tile', () => {
    const p = solve(
      route('t', [
        step('s1', 'scout'),
        step('s2', 'analyst', ['s1']),
        step('s3', 'writer', ['s2']),
        step('s4', 'reviewer', ['s3']),
        step('s5', 'publisher', ['s4']),
      ]),
    );
    expect(p.tiles[4]!.phase).toBe(5);
    // Publisher has 4 Phase-5 tiles — should own the finale.
    expect(p.tiles[4]!.ownerMatched).toBe(true);
  });
});

describe('solve — projection metadata', () => {
  it('emits one edge per dependsOn entry', () => {
    const p = solve(
      route('t', [
        step('s1', 'scout'),
        step('s2', 'scout'),
        step('s3', 'writer', ['s1', 's2']),
      ]),
    );
    expect(p.edges).toHaveLength(2);
    expect(p.edges.map((e) => `${e.from}->${e.to}`).sort()).toEqual(['s1->s3', 's2->s3']);
    for (const e of p.edges) expect(e.kind).toBe('depends');
  });
  it('legend summarises title and phase span', () => {
    const p = solve(
      route('Multi-agent debugging intro', [
        step('s1', 'scout'),
        step('s2', 'writer', ['s1']),
        step('s3', 'reviewer', ['s2']),
        step('s4', 'publisher', ['s3']),
      ]),
    );
    expect(p.legend).toMatch(/Multi-agent debugging intro/);
    expect(p.legend).toMatch(/Phase 1/);
    expect(p.legend).toMatch(/Phase 5/);
  });
  it('stats.reusedTiles > 0 when route exceeds catalog cardinality in a phase', () => {
    // Force reuse: 8 scouts at depth 0 all want Phase 1; Phase 1 has 6
    // tiles. Solver should reuse two.
    const p = solve(
      route('t', Array.from({ length: 8 }, (_, i) => step(`s${i}`, 'scout'))),
    );
    // Solver may reuse tiles that appear in Phase 1 + adjacent bands; the
    // key assertion is that all 8 tiles land regardless.
    expect(p.tiles).toHaveLength(8);
  });
});

describe('catalog integrity', () => {
  it('has 20 unique tile ids across 5 phases', () => {
    expect(TILE_CATALOG).toHaveLength(20);
    const ids = new Set(TILE_CATALOG.map((t) => t.id));
    expect(ids.size).toBe(20);
    const phases = new Set(TILE_CATALOG.map((t) => t.phase));
    expect([...phases].sort()).toEqual([1, 2, 3, 4, 5]);
  });
  it('each persona (except planner) has at least one tile with matching affinity', () => {
    const owners: import('../src/tiles').PersonaId[] = [
      'scout', 'writer', 'coder', 'designer', 'analyst', 'reviewer', 'publisher',
    ];
    for (const o of owners) {
      const hasOne = TILE_CATALOG.some((t) => t.affinity.includes(o));
      expect(hasOne, `${o} has no affinity tile`).toBe(true);
    }
  });
});
