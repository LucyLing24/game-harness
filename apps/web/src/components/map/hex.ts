// Hex geometry constants + terrain tile pool. Extracted from MapCanvas
// so layout logic is testable in isolation.

// Pointy-top hex. A single tile is TILE_W wide (flat sides on left and
// right); its height is TILE_W · 2/√3. Kissing distances follow from
// that geometry:
//   • horizontal neighbour  → dx = TILE_W
//   • diagonal (SE/SW/NE/NW) → dx = TILE_W/2, dy = TILE_H · 3/4
export const TILE_W = 160;
export const TILE_H = TILE_W * (2 / Math.sqrt(3));
export const SIBLING_STEP = TILE_W;
export const ROW_STEP = TILE_H * 0.75;

// PNG pool per depth. Pick tiles deterministically from the id so
// re-renders don't reshuffle terrain.
export const TERRAIN: string[][] = [
  ['LIA1', 'LIA2', 'LIA3', 'LIA4', 'LIA5', 'LIA6'],
  ['L2B1', 'L2B2', 'L2B3', 'L2B4'],
  ['L3C1', 'L3C2', 'L3C3'],
  ['L4D1', 'L4D2', 'L4D3'],
  ['L5E1', 'L5E2', 'L5E3', 'L5E4', 'L5E5'],
];
export const ALL_TILES = TERRAIN.flat();
export const tileUrl = (name: string) => `/tiles/${name}.png`;

// FNV-1a: stable, no dep on Math.random.
export function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h;
}

// The plan hex is treated as a virtual root at depth 0.
export const PLAN_ID = '__plan__';
