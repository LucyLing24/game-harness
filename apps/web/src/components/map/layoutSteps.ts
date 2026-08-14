// DAG layout for the plan tree. Extracted from MapCanvas so it stays
// unit-testable (see tests/unit/tree.test.ts).
//
// Given a list of PlanSteps, produces one Node per step (plus a virtual
// PLAN_ID root). Depth is longest-path from plan; siblings within a
// row are centred and interleaved so hexes nest.

import type { PlanStep } from '@game-harness/shared';
import {
  hashId,
  PLAN_ID,
  ROW_STEP,
  SIBLING_STEP,
  TERRAIN,
} from './hex';

export interface Node {
  id: string;
  depth: number;
  parents: string[];
  tile: string;
  x: number;
  y: number;
  isPlan: boolean;
  step?: PlanStep;
}

export function layoutSteps(steps: PlanStep[]): Node[] {
  const nodes = new Map<string, Node>();
  nodes.set(PLAN_ID, {
    id: PLAN_ID,
    depth: 0,
    parents: [],
    tile: 'LIA1',
    x: 0,
    y: 0,
    isPlan: true,
  });
  if (steps.length === 0) return [...nodes.values()];

  const stepById = new Map(steps.map((s) => [s.id, s]));
  const depthOf = new Map<string, number>();
  const walk = (id: string): number => {
    if (depthOf.has(id)) return depthOf.get(id)!;
    const s = stepById.get(id);
    if (!s) return 0;
    const d =
      s.dependsOn.length === 0
        ? 1
        : Math.max(...s.dependsOn.map((p) => walk(p))) + 1;
    depthOf.set(id, d);
    return d;
  };
  for (const s of steps) walk(s.id);

  const byDepth = new Map<number, PlanStep[]>();
  for (const s of steps) {
    const d = depthOf.get(s.id) ?? 1;
    const arr = byDepth.get(d) ?? [];
    arr.push(s);
    byDepth.set(d, arr);
  }
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  for (const d of depths) {
    const row = byDepth.get(d)!;
    row.sort((a, b) => a.createdAt - b.createdAt);
    const half = (row.length - 1) / 2;
    const rowOffsetX = d % 2 === 0 ? 0 : SIBLING_STEP / 2;
    row.forEach((s, i) => {
      const idx = i - half;
      const parents = s.dependsOn.length ? s.dependsOn : [PLAN_ID];
      const pool = TERRAIN[Math.min(d, TERRAIN.length - 1)]!;
      const tile = s.tile ?? pool[hashId(s.id) % pool.length]!;
      nodes.set(s.id, {
        id: s.id,
        depth: d,
        parents,
        tile,
        x: idx * SIBLING_STEP + rowOffsetX,
        y: d * ROW_STEP,
        isPlan: false,
        step: s,
      });
    });
  }
  return [...nodes.values()];
}

// For each sub-agent (owner) with at least one step, pick the hex the
// worker should be standing on right now. Priority:
//   1. any RUNNING or JUDGING step
//   2. any BLOCKED step
//   3. the most recently DONE step
//   4. earliest PENDING/READY step (waiting for prev)
export function workerHexFor(
  owner: string,
  steps: PlanStep[],
  byId: Map<string, Node>,
): Node | null {
  const owned = steps.filter((s) => s.owner === owner);
  if (owned.length === 0) return null;
  const pick =
    owned.find((s) => s.status === 'running' || s.status === 'judging') ??
    owned.find((s) => s.status === 'blocked') ??
    [...owned]
      .filter((s) => s.status === 'done')
      .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))[0] ??
    owned[0];
  return pick ? (byId.get(pick.id) ?? null) : null;
}

export function activeStepFor(owner: string, steps: PlanStep[]): PlanStep | null {
  const owned = steps.filter((s) => s.owner === owner);
  return (
    owned.find((s) => s.status === 'running' || s.status === 'judging') ??
    owned.find((s) => s.status === 'blocked') ??
    [...owned]
      .filter((s) => s.status === 'done')
      .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))[0] ??
    null
  );
}
