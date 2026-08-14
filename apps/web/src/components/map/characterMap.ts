export interface CharacterAsset {
  rigDir: string;
  rigFile: string;
  factionScale: number;
}

// 6 rigs available: SAG1/SAG2 (thinker), SCT1/SCT2 (scout), MUS1/MUS2
// (muscle / gravitas). plan reuses MUS1 for maximum presence.
const RIG_DIR = '/character-lib/ASSET/CHARACTER/';

// Keys match the persona ids in apps/dsh-runtime/personae/*/manifest.yml.
export const CHARACTER_MAP: Record<string, CharacterAsset> = {
  plan:      { rigDir: RIG_DIR, rigFile: 'MUS1.rig.json', factionScale: 1.0 },
  scout:     { rigDir: RIG_DIR, rigFile: 'SCT1.rig.json', factionScale: 0.9 },
  analyst:   { rigDir: RIG_DIR, rigFile: 'SCT2.rig.json', factionScale: 0.9 },
  writer:    { rigDir: RIG_DIR, rigFile: 'SAG1.rig.json', factionScale: 0.85 },
  coder:     { rigDir: RIG_DIR, rigFile: 'SAG2.rig.json', factionScale: 0.85 },
  designer:  { rigDir: RIG_DIR, rigFile: 'SAG1.rig.json', factionScale: 0.85 },
  reviewer:  { rigDir: RIG_DIR, rigFile: 'MUS2.rig.json', factionScale: 1.0 },
  publisher: { rigDir: RIG_DIR, rigFile: 'MUS1.rig.json', factionScale: 1.0 },
};

export function characterFor(id: string): CharacterAsset | undefined {
  return CHARACTER_MAP[id];
}
