import { describe, it, expect, beforeAll } from 'vitest';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createRegistry,
  loadPersonaeFromDir,
  type Persona,
} from '../src/index';

// Build a synthetic persona tree in tmp and exercise the loader against
// it. Kept independent of the real apps/dsh-runtime/personae/ tree so
// this test doesn't break when we rename or add personae there.

function stageTree(root: string, seed: Record<string, { manifest: string; soul: string } | 'skip-manifest' | 'skip-soul'>) {
  for (const [id, cfg] of Object.entries(seed)) {
    const dir = join(root, id);
    mkdirSync(dir, { recursive: true });
    if (cfg === 'skip-manifest') {
      writeFileSync(join(dir, 'persona.md'), '# empty');
    } else if (cfg === 'skip-soul') {
      writeFileSync(join(dir, 'manifest.yml'), `id: ${id}\nname: x\ntools: []\n`);
    } else {
      writeFileSync(join(dir, 'persona.md'), cfg.soul);
      writeFileSync(join(dir, 'manifest.yml'), cfg.manifest);
    }
  }
}

describe('loadPersonaeFromDir', () => {
  it('loads a well-formed persona directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'persona-'));
    stageTree(root, {
      scout: {
        manifest: `id: scout\nname: 侦察\ntools: [web_fetch, fs_read]\nmodel: kimi-k2.6\ncontextWindow: 24\nmaxToolIters: 24\njudgeMode:\n  repeats: 3\n  threshold: 0.66\n`,
        soul: '# Scout persona',
      },
    });
    const p = loadPersonaeFromDir(root);
    expect(p).toHaveLength(1);
    expect(p[0]!.id).toBe('scout');
    expect(p[0]!.name).toBe('侦察');
    expect(p[0]!.tools).toEqual(['web_fetch', 'fs_read']);
    expect(p[0]!.model).toBe('kimi-k2.6');
    expect(p[0]!.contextWindow).toBe(24);
    expect(p[0]!.judgeMode?.repeats).toBe(3);
    expect(p[0]!.judgeMode?.threshold).toBe(0.66);
    expect(p[0]!.systemPrompt).toContain('Scout persona');
    expect(p[0]!.systemPromptPath).toContain('persona.md');
  });

  it('skips directories missing manifest OR persona.md', () => {
    const root = mkdtempSync(join(tmpdir(), 'persona-'));
    stageTree(root, {
      'no-manifest': 'skip-manifest',
      'no-soul': 'skip-soul',
    });
    expect(loadPersonaeFromDir(root)).toEqual([]);
  });

  it('throws on unknown persona id', () => {
    const root = mkdtempSync(join(tmpdir(), 'persona-'));
    stageTree(root, {
      'unknown-mate': {
        manifest: 'id: unknown-mate\nname: x\ntools: []\n',
        soul: 'x',
      },
    });
    expect(() => loadPersonaeFromDir(root)).toThrow(/unknown persona id/);
  });

  it('throws when id in manifest disagrees with directory name', () => {
    const root = mkdtempSync(join(tmpdir(), 'persona-'));
    stageTree(root, {
      scout: {
        manifest: 'id: writer\nname: x\ntools: []\n',
        soul: 'x',
      },
    });
    expect(() => loadPersonaeFromDir(root)).toThrow(/does not match directory name/);
  });

  it('throws on malformed YAML', () => {
    const root = mkdtempSync(join(tmpdir(), 'persona-'));
    stageTree(root, {
      scout: {
        manifest: 'id: scout\ntools: [unbalanced',
        soul: 'x',
      },
    });
    expect(() => loadPersonaeFromDir(root)).toThrow(/manifest\.yml parse failed/);
  });

  it('preserves canonical order regardless of directory-listing order', () => {
    const root = mkdtempSync(join(tmpdir(), 'persona-'));
    stageTree(root, {
      publisher: { manifest: 'id: publisher\nname: p\ntools: []\n', soul: 'p' },
      scout: { manifest: 'id: scout\nname: s\ntools: []\n', soul: 's' },
      planner: { manifest: 'id: planner\nname: pl\ntools: []\n', soul: 'pl' },
      writer: { manifest: 'id: writer\nname: w\ntools: []\n', soul: 'w' },
    });
    const p = loadPersonaeFromDir(root);
    expect(p.map((x) => x.id)).toEqual(['planner', 'scout', 'writer', 'publisher']);
  });
});

describe('createRegistry', () => {
  const fake = (id: string): Persona => ({
    id: id as Persona['id'],
    name: id,
    tools: [],
    systemPromptPath: `/tmp/${id}/persona.md`,
    systemPrompt: `# ${id}`,
  });

  it('exposes list / get / require / root', () => {
    const r = createRegistry('/tmp/x', [fake('scout'), fake('writer')]);
    expect(r.root).toBe('/tmp/x');
    expect(r.list().map((p) => p.id)).toEqual(['scout', 'writer']);
    expect(r.get('scout')?.name).toBe('scout');
    expect(r.get('coder')).toBeUndefined();
    expect(r.require('writer').name).toBe('writer');
    expect(() => r.require('coder')).toThrow(/unknown persona/);
  });
});

// Integration check — apps/dsh-runtime/personae is the real tree we ship.
describe('shipped personae directory', () => {
  const root = resolve(__dirname, '../../../apps/dsh-runtime/personae');
  let loaded: Persona[];
  beforeAll(() => {
    loaded = loadPersonaeFromDir(root);
  });

  it('loads exactly 8 personae in the canonical order', () => {
    expect(loaded.map((p) => p.id)).toEqual([
      'planner',
      'scout',
      'analyst',
      'writer',
      'coder',
      'designer',
      'reviewer',
      'publisher',
    ]);
  });

  it('every persona has a non-trivial system prompt', () => {
    for (const p of loaded) {
      expect(p.systemPrompt.length, `${p.id}`).toBeGreaterThan(50);
    }
  });

  it('planner exposes only route_plan + map_generate; no fs / web / bash', () => {
    const planner = loaded.find((p) => p.id === 'planner')!;
    expect(planner.tools.sort()).toEqual(['map_generate', 'route_plan']);
  });

  it('coder is the only persona granted bash_exec', () => {
    const withBash = loaded.filter((p) => p.tools.includes('bash_exec'));
    expect(withBash.map((p) => p.id)).toEqual(['coder']);
  });

  it('scout / analyst are the only web-search consumers', () => {
    const withSearch = loaded
      .filter((p) => p.tools.includes('web_search'))
      .map((p) => p.id)
      .sort();
    expect(withSearch).toEqual(['analyst', 'scout']);
  });

  it('every persona sits on kimi-k2.6 by default', () => {
    for (const p of loaded) {
      expect(p.model, p.id).toBe('kimi-k2.6');
      expect(p.provider, p.id).toBe('kimi');
    }
  });
});
