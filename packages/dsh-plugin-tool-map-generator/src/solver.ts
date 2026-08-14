// Hex-map constraint solver.
//
// Input:  abstract DAG of steps { id, owner, dependsOn }
// Output: MapProjection { tiles[{id, tile, x, y}], edges[{from,to,kind}], legend }
//
// Hard constraints:
//   H1: every step gets exactly one tile + (x, y)
//   H2: (x, y) unique across all tiles (no overlap)
//   H3: y = row for depth d = d · ROW_STEP; DAG layered top→down
//   H4: tile phase >= phaseForDepth(d, maxDepth) - 1 (respect arc order)
//   H5: tile id is not reused inside one route (aesthetic hard rule)
//
// Soft constraints (weighted; picked at solve time):
//   S1: owner in tile.affinity (weight 3.0)
//   S2: no sibling on same row shares the same tile (weight 2.0)
//   S3: tile phase equals phaseForDepth(d, maxDepth) (weight 1.5)
//   S4: rows are centered around x = 0 (baked into layout, not scored)
//
// Solver: layer-by-layer greedy with per-node score maximization; if it
// cannot land a valid pick within `MAX_ATTEMPTS`, it drops H5 for that
// node and tries again ("tile reuse allowed"). This never fails to
// produce output for well-formed DAGs (finite acyclic).

import type { TileId } from '@game-harness/shared';
import {
  TILE_CATALOG,
  phaseForDepth,
  type PersonaId,
  type Phase,
  type TileMeta,
} from './tiles.js';

export interface RouteStep {
  id: string;
  title: string;
  owner: PersonaId | string;
  dependsOn: string[];
  description?: string;
}

export interface Route {
  title: string;
  steps: RouteStep[];
}

export interface PlacedTile {
  id: string;
  tile: TileId;
  x: number;
  y: number;
  depth: number;
  phase: Phase;
  ownerMatched: boolean;
}

export interface ProjectedEdge {
  from: string;
  to: string;
  kind: 'depends';
}

export interface MapProjection {
  tiles: PlacedTile[];
  edges: ProjectedEdge[];
  legend: string;
  stats: {
    totalScore: number;
    reusedTiles: number;      // count of tiles that had to be reused (H5 relaxed)
    ownerMismatched: number;  // count of tiles whose affinity didn't match owner
  };
}

// Layout geometry — matches apps/web/src/components/hex.ts so the
// solver's output is directly renderable without further adjustment.
const TILE_W = 160;
const TILE_H = TILE_W * (2 / Math.sqrt(3));
const SIBLING_STEP = TILE_W;
const ROW_STEP = TILE_H * 0.75;

const W_OWNER = 3.0;
const W_NO_SIBLING_DUP = 2.0;
const W_PHASE_MATCH = 1.5;
const PHASE_MONOTONIC_BAND = 1;     // tile phase may lag by up to 1 without violating H4

function scoreTile(
  tile: TileMeta,
  step: RouteStep,
  depth: number,
  maxDepth: number,
  siblingTilesOnRow: Set<TileId>,
): number {
  let s = 0;
  if (tile.affinity.length === 0) {
    s += W_OWNER * 0.5; // generic tiles are always acceptable, less than a match
  } else if (tile.affinity.includes(step.owner as PersonaId)) {
    s += W_OWNER;
  }
  if (!siblingTilesOnRow.has(tile.id)) s += W_NO_SIBLING_DUP;
  const target = phaseForDepth(depth, maxDepth);
  if (tile.phase === target) s += W_PHASE_MATCH;
  else s += Math.max(0, W_PHASE_MATCH - Math.abs(tile.phase - target) * 0.5);
  return s;
}

interface LayoutRow {
  depth: number;
  steps: RouteStep[];
}

export function layerByDepth(route: Route): LayoutRow[] {
  const stepById = new Map(route.steps.map((s) => [s.id, s]));
  const depthOf = new Map<string, number>();
  const walk = (id: string, seen = new Set<string>()): number => {
    if (depthOf.has(id)) return depthOf.get(id)!;
    if (seen.has(id)) {
      throw new Error(`cycle detected in route at step "${id}"`);
    }
    seen.add(id);
    const step = stepById.get(id);
    if (!step) return 0;
    const d = step.dependsOn.length === 0
      ? 0
      : Math.max(...step.dependsOn.map((p) => walk(p, seen))) + 1;
    depthOf.set(id, d);
    seen.delete(id);
    return d;
  };
  for (const s of route.steps) walk(s.id);
  const rows = new Map<number, RouteStep[]>();
  for (const s of route.steps) {
    const d = depthOf.get(s.id) ?? 0;
    if (!rows.has(d)) rows.set(d, []);
    rows.get(d)!.push(s);
  }
  const sorted = [...rows.entries()].sort(([a], [b]) => a - b);
  // Preserve authoring order within a row.
  return sorted.map(([depth, steps]) => ({ depth, steps }));
}

export interface SolveOptions {
  /** When true (default), tiles must not repeat inside one plan (H5). */
  disallowTileReuse?: boolean;
}

export function solve(route: Route, opts: SolveOptions = {}): MapProjection {
  const disallowReuse = opts.disallowTileReuse ?? true;
  if (route.steps.length === 0) {
    return {
      tiles: [],
      edges: [],
      legend: emptyLegend(route.title),
      stats: { totalScore: 0, reusedTiles: 0, ownerMismatched: 0 },
    };
  }
  const rows = layerByDepth(route);
  const maxDepth = rows[rows.length - 1]!.depth;
  const used = new Set<TileId>();
  const tiles: PlacedTile[] = [];
  let totalScore = 0;
  let reusedTiles = 0;
  let ownerMismatched = 0;

  for (const row of rows) {
    const rowTiles: PlacedTile[] = [];
    // Precompute placement x for this row (centered around 0).
    const n = row.steps.length;
    const half = (n - 1) / 2;
    const yOffset = row.depth * ROW_STEP;
    // Odd rows get half-tile x offset so hexes nest.
    const rowOffsetX = row.depth % 2 === 0 ? 0 : SIBLING_STEP / 2;
    const siblingTilesOnRow = new Set<TileId>();
    row.steps.forEach((step, i) => {
      const x = (i - half) * SIBLING_STEP + rowOffsetX;
      const pick = pickTile(
        step,
        row.depth,
        maxDepth,
        used,
        siblingTilesOnRow,
        disallowReuse,
      );
      totalScore += pick.score;
      if (pick.reused) reusedTiles++;
      const meta = pick.meta;
      const ownerMatched =
        meta.affinity.length === 0 ||
        meta.affinity.includes(step.owner as PersonaId);
      if (!ownerMatched) ownerMismatched++;
      used.add(meta.id);
      siblingTilesOnRow.add(meta.id);
      rowTiles.push({
        id: step.id,
        tile: meta.id,
        x,
        y: yOffset,
        depth: row.depth,
        phase: meta.phase,
        ownerMatched,
      });
    });
    tiles.push(...rowTiles);
  }

  const edges: ProjectedEdge[] = [];
  for (const step of route.steps) {
    for (const parentId of step.dependsOn) {
      edges.push({ from: parentId, to: step.id, kind: 'depends' });
    }
  }
  return {
    tiles,
    edges,
    legend: renderLegend(route.title, tiles),
    stats: { totalScore, reusedTiles, ownerMismatched },
  };
}

interface Pick {
  meta: TileMeta;
  score: number;
  reused: boolean;
}

// Priority ladder — first non-empty pool wins; within a pool, highest
// score wins. This resolves the tension between "owner match should
// dominate" (a writer must feel like a writer, not a generic tent) and
// "arc must not run backwards" (a Phase-5 delivery hex should never
// appear at depth 0 of a five-step arc).
//
//   P1: unused, owner-affinity match, arc-compatible (phase ≥ target − 1)
//   P2: unused, owner-affinity match, any phase        (owner wins over arc for short routes)
//   P3: unused, generic tile,          arc-compatible
//   P4: unused, ANY tile,              arc-compatible
//   P5: reused ANY tile,               arc-compatible  (H5 relaxed)
//
// Arc-compatible = tile.phase >= target - PHASE_MONOTONIC_BAND. This is
// asymmetric: a tile ahead of the target is fine (early over-delivery),
// a tile behind by more than the band is forbidden (arc regression).
function pickTile(
  step: RouteStep,
  depth: number,
  maxDepth: number,
  used: Set<TileId>,
  siblingTilesOnRow: Set<TileId>,
  disallowReuse: boolean,
): Pick {
  const target = phaseForDepth(depth, maxDepth);
  const isOwnerMatch = (t: TileMeta) =>
    t.affinity.includes(step.owner as PersonaId);
  const isGeneric = (t: TileMeta) => t.affinity.length === 0;
  const isArcCompatible = (t: TileMeta) =>
    t.phase >= target - PHASE_MONOTONIC_BAND;
  const notReused = (t: TileMeta) => !disallowReuse || !used.has(t.id);

  const bestOf = (pool: TileMeta[]): Pick | null => {
    if (pool.length === 0) return null;
    const scored = pool
      .map((meta) => ({
        meta,
        score: scoreTile(meta, step, depth, maxDepth, siblingTilesOnRow),
      }))
      .sort((a, b) => b.score - a.score);
    return { meta: scored[0]!.meta, score: scored[0]!.score, reused: false };
  };

  // P1: unused owner-match, in-band
  const p1 = TILE_CATALOG.filter(
    (t) => notReused(t) && isOwnerMatch(t) && isArcCompatible(t),
  );
  const winner1 = bestOf(p1);
  if (winner1) return winner1;

  // P2: unused owner-match, any phase — ONLY when the arc has room to
  // flex. Roots (depth 0) and tails (depth maxDepth) must obey arc, or
  // the story reads wrong: a Phase-2 scout tile at the finale looks
  // like the arc regressed. Middle depths and single-node routes can
  // trade arc for owner match.
  const isExtreme = maxDepth > 0 && (depth === 0 || depth === maxDepth);
  if (!isExtreme) {
    const p2 = TILE_CATALOG.filter((t) => notReused(t) && isOwnerMatch(t));
    const winner2 = bestOf(p2);
    if (winner2) return winner2;
  }

  // P3: unused generic, in-band
  const p3 = TILE_CATALOG.filter(
    (t) => notReused(t) && isGeneric(t) && isArcCompatible(t),
  );
  const winner3 = bestOf(p3);
  if (winner3) return winner3;

  // P4: unused anything, in-band
  const p4 = TILE_CATALOG.filter((t) => notReused(t) && isArcCompatible(t));
  const winner4 = bestOf(p4);
  if (winner4) return winner4;

  // P5: relax H5 — allow reuse; prefer owner match.
  const p5Owner = TILE_CATALOG.filter(
    (t) => isOwnerMatch(t) && isArcCompatible(t),
  );
  const p5 = p5Owner.length > 0
    ? p5Owner
    : TILE_CATALOG.filter(isArcCompatible);
  const scored = p5
    .map((meta) => ({
      meta,
      score: scoreTile(meta, step, depth, maxDepth, siblingTilesOnRow),
    }))
    .sort((a, b) => b.score - a.score);
  const winner = scored[0]!;
  return { meta: winner.meta, score: winner.score, reused: true };
}

function emptyLegend(title: string): string {
  return `${title || 'plan'} · (no steps)`;
}

function renderLegend(title: string, tiles: PlacedTile[]): string {
  const phases = new Set(tiles.map((t) => t.phase));
  const parts = [...phases].sort().map((p) => `Phase ${p}`);
  return `${title} · ${tiles.length} step${tiles.length === 1 ? '' : 's'} · ${parts.join(' → ')}`;
}

export const GEOMETRY = { TILE_W, TILE_H, SIBLING_STEP, ROW_STEP };
