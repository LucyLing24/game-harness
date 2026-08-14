import { describe, it, expect } from 'vitest';
import type { PlanStep } from '@game-harness/shared';
// Import from the extracted layout module directly, not through MapCanvas —
// pulling MapCanvas drags zustand into the test module graph, and vitest
// runs at the repo root where zustand is only hoisted for the web app.
import { layoutSteps } from '../../apps/web/src/components/map/layoutSteps';

const step = (
  id: string,
  owner: string,
  dependsOn: string[] = [],
): PlanStep => ({
  id,
  title: id,
  owner,
  dependsOn,
  status: 'pending',
  createdAt: parseInt(id.replace(/\D/g, ''), 10) || 0,
  updatedAt: 0,
  attempt: 0,
});

describe('layoutSteps', () => {
  it('places plan at the origin when there are no steps', () => {
    const nodes = layoutSteps([]);
    expect(nodes).toHaveLength(1);
    const [plan] = nodes;
    expect(plan!.isPlan).toBe(true);
    expect(plan!.x).toBe(0);
    expect(plan!.y).toBe(0);
  });

  it('places root steps below plan at depth 1', () => {
    const nodes = layoutSteps([step('s1', 'scout')]);
    expect(nodes).toHaveLength(2);
    const s1 = nodes.find((n) => n.id === 's1')!;
    expect(s1.depth).toBe(1);
    expect(s1.y).toBeGreaterThan(0);
  });

  it('depth is max(parent) + 1 in a diamond DAG', () => {
    // s1 → s2, s1 → s3, {s2,s3} → s4 : s4 must be depth 3
    const steps = [
      step('s1', 'scout'),
      step('s2', 'writer', ['s1']),
      step('s3', 'analyst', ['s1']),
      step('s4', 'publisher', ['s2', 's3']),
    ];
    const nodes = layoutSteps(steps);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    expect(byId.get('s1')!.depth).toBe(1);
    expect(byId.get('s2')!.depth).toBe(2);
    expect(byId.get('s3')!.depth).toBe(2);
    expect(byId.get('s4')!.depth).toBe(3);
  });

  it('siblings on the same depth are strictly left-to-right', () => {
    const steps = [
      step('s1', 'scout'),
      step('s2', 'writer'),
      step('s3', 'analyst'),
    ];
    const nodes = layoutSteps(steps);
    const xs = ['s1', 's2', 's3'].map((id) => nodes.find((n) => n.id === id)!.x);
    expect(xs[0]).toBeLessThan(xs[1]!);
    expect(xs[1]).toBeLessThan(xs[2]!);
  });

  it('uses the tile chosen by the plan agent when present', () => {
    const s: PlanStep = { ...step('s1', 'scout'), tile: 'L2B1' };
    const nodes = layoutSteps([s]);
    const n = nodes.find((n) => n.id === 's1')!;
    expect(n.tile).toBe('L2B1');
  });

  it('falls back to a stable hash pick when the step has no tile', () => {
    const a = layoutSteps([step('s1', 'scout')]);
    const b = layoutSteps([step('s1', 'scout'), step('s2', 'writer')]);
    const a1 = a.find((n) => n.id === 's1')!;
    const b1 = b.find((n) => n.id === 's1')!;
    expect(b1.tile).toBe(a1.tile);
  });
});
