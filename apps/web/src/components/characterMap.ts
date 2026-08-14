export interface CharacterAsset {
  rigDir: string;
  rigFile: string;
  factionScale: number;
}

// 6 rigs available: SAG1/SAG2, SCT1/SCT2, MUS1/MUS2. plan reuses MUS1 (最气派).
const RIG_DIR = '/character-lib/ASSET/CHARACTER/';

export const CHARACTER_MAP: Record<string, CharacterAsset> = {
  plan:      { rigDir: RIG_DIR, rigFile: 'MUS1.rig.json', factionScale: 1.0 },
  scout:     { rigDir: RIG_DIR, rigFile: 'SCT1.rig.json', factionScale: 0.9 },
  writer:    { rigDir: RIG_DIR, rigFile: 'SAG1.rig.json', factionScale: 0.85 },
  designer:  { rigDir: RIG_DIR, rigFile: 'SAG2.rig.json', factionScale: 0.85 },
  analyst:   { rigDir: RIG_DIR, rigFile: 'SCT2.rig.json', factionScale: 0.9 },
  reviewer:  { rigDir: RIG_DIR, rigFile: 'MUS2.rig.json', factionScale: 1.0 },
  publisher: { rigDir: RIG_DIR, rigFile: 'MUS1.rig.json', factionScale: 1.0 },
  critic:    { rigDir: RIG_DIR, rigFile: 'MUS2.rig.json', factionScale: 1.0 },
};

export function characterFor(id: string): CharacterAsset | undefined {
  return CHARACTER_MAP[id];
}
