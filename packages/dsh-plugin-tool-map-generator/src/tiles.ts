// Tile catalog with per-tile phase + owner-affinity metadata.
//
// Phase runs 1→5 (setup → dig → process → decode → deliver). Route depth
// maps monotonically to phase: root depth 0 lands in Phase 1; deeper
// nodes bias toward later phases. Owner-affinity records which persona
// each tile's art was drawn for — the solver prefers matching but will
// substitute when necessary.
//
// The catalog is the union of what we shipped with the OpenClaw-era
// plan agent's SOUL.md. It is authoritative here and reads exactly the
// same 20 ids.

import type { TileId } from '@game-harness/shared';

export type Phase = 1 | 2 | 3 | 4 | 5;

export type PersonaId =
  | 'planner'
  | 'scout'
  | 'writer'
  | 'coder'
  | 'designer'
  | 'analyst'
  | 'reviewer'
  | 'publisher';

export interface TileMeta {
  id: TileId;
  phase: Phase;
  /** Personas the tile was drawn for. Empty = generic (fits any owner). */
  affinity: PersonaId[];
  /** Human-readable art description; used for legend generation. */
  hint: string;
}

export const TILE_CATALOG: TileMeta[] = [
  // Phase 1 · setup / entry
  { id: 'LIA1', phase: 1, affinity: [], hint: 'base camp with tents & campfire (kickoff)' },
  { id: 'LIA2', phase: 1, affinity: ['analyst'], hint: 'planning tent with round table & whiteboard' },
  { id: 'LIA3', phase: 1, affinity: ['designer'], hint: 'empty exhibit board & catalog wall' },
  { id: 'LIA4', phase: 1, affinity: ['designer', 'coder'], hint: 'tent + toolbox + shovel + lantern' },
  { id: 'LIA5', phase: 1, affinity: ['scout'], hint: 'sandy site with footprint & flag' },
  { id: 'LIA6', phase: 1, affinity: ['scout'], hint: 'descent ladders into a pit, warning sign' },
  // Phase 2 · dig / collect
  { id: 'L2B1', phase: 2, affinity: ['scout'], hint: 'dug pit with shovel & rake' },
  { id: 'L2B2', phase: 2, affinity: ['scout'], hint: 'square pit being brushed clean' },
  { id: 'L2B3', phase: 2, affinity: ['scout', 'analyst'], hint: 'sifting rubble with calculator & magnifier' },
  { id: 'L2B4', phase: 2, affinity: ['analyst'], hint: 'stepped pit with rulers & notepad' },
  // Phase 3 · process / catalog
  { id: 'L3C1', phase: 3, affinity: ['analyst', 'coder'], hint: 'dark tent with desk, computer, printer' },
  { id: 'L3C2', phase: 3, affinity: ['designer'], hint: 'stone stair + arched gate + direction sign' },
  { id: 'L3C3', phase: 3, affinity: ['analyst'], hint: 'stone-column fragment with rulers (restoration)' },
  // Phase 4 · decode / review
  { id: 'L4D1', phase: 4, affinity: ['writer'], hint: 'glyph wall, scroll, writing tablet' },
  { id: 'L4D2', phase: 4, affinity: ['reviewer'], hint: 'cracked wall opening with "A" sign & barrier tape' },
  { id: 'L4D3', phase: 4, affinity: ['reviewer', 'coder'], hint: 'sealed stone block "B" with blueprints' },
  // Phase 5 · deliver / unveil
  { id: 'L5E1', phase: 5, affinity: ['publisher'], hint: 'pyramid steps + spotlight + twin columns' },
  { id: 'L5E2', phase: 5, affinity: ['publisher'], hint: 'golden lamp on lit pedestal' },
  { id: 'L5E3', phase: 5, affinity: ['publisher'], hint: 'observatory dome with star maps & orrery' },
  { id: 'L5E4', phase: 5, affinity: ['publisher'], hint: 'underwater temple vault' },
];

const BY_ID = new Map(TILE_CATALOG.map((t) => [t.id, t]));

export function tileMeta(id: TileId): TileMeta | undefined {
  return BY_ID.get(id);
}

export const TILES_BY_PHASE = ((): Record<Phase, TileMeta[]> => {
  const out: Record<Phase, TileMeta[]> = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  for (const t of TILE_CATALOG) out[t.phase].push(t);
  return out;
})();

// Depth → phase mapping. Route depth is 0..N; the map has 5 phases. We
// clamp so a shallow plan (depth ≤ 2) reads as 1→2→5, not 1→2→3→4→5.
// The solver receives this as a hint, then softens if the map is deeper
// than 5.
export function phaseForDepth(depth: number, maxDepth: number): Phase {
  if (maxDepth <= 0) return 1;
  if (depth === maxDepth) return 5; // deepest always closes with delivery
  if (depth === 0) return 1;         // root always opens with setup
  // Interpolate 2..4 across the middle
  const inner = depth / maxDepth; // 0..1
  const p = Math.round(1 + inner * 4);
  return Math.min(5, Math.max(1, p)) as Phase;
}
