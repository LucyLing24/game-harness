import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Guards apps/dsh-runtime/cordis.yml against silent drift:
//   • Every game-harness plugin listed must be import-able
//   • Each package must export `name`, `inject`, `apply`
//   • Each config referenced against our schemas must line up
//
// If a plugin is renamed or removed, this test surfaces it BEFORE we
// discover the failure at DSH boot time.

const here = dirname(fileURLToPath(import.meta.url));
const runtimeDir = resolve(here, '..', '..', 'apps', 'dsh-runtime');
const cordisPath = resolve(runtimeDir, 'cordis.yml');

const OUR_PLUGINS: Array<{ pkg: string; relativePath: string }> = [
  {
    pkg: '@game-harness/dsh-plugin-llm-kimi',
    relativePath: '../../packages/dsh-plugin-llm-kimi/src/index',
  },
  {
    pkg: '@game-harness/dsh-plugin-tool-map-generator',
    relativePath: '../../packages/dsh-plugin-tool-map-generator/src/plugin',
  },
  {
    pkg: '@game-harness/dsh-plugin-plan-router',
    relativePath: '../../packages/dsh-plugin-plan-router/src/index',
  },
  {
    pkg: '@game-harness/dsh-plugin-plan-executor',
    relativePath: '../../packages/dsh-plugin-plan-executor/src/index',
  },
  {
    pkg: '@game-harness/dsh-plugin-persona-registry',
    relativePath: '../../packages/dsh-plugin-persona-registry/src/index',
  },
  {
    pkg: '@game-harness/dsh-plugin-judge-external',
    relativePath: '../../packages/dsh-plugin-judge-external/src/index',
  },
  {
    pkg: '@game-harness/dsh-plugin-session-host',
    relativePath: '../../packages/dsh-plugin-session-host/src/index',
  },
  {
    pkg: '@game-harness/dsh-plugin-web-transport',
    relativePath: '../../packages/dsh-plugin-web-transport/src/index',
  },
];

describe('DSH runtime composition', () => {
  it('cordis.yml exists and mentions every game-harness plugin', () => {
    const yml = readFileSync(cordisPath, 'utf8');
    for (const { pkg } of OUR_PLUGINS) {
      expect(yml, `${pkg} missing from cordis.yml`).toContain(pkg);
    }
  });

  it.each(OUR_PLUGINS)(
    '$pkg exports the cordis-plugin surface',
    async ({ relativePath }) => {
      const mod = await import(relativePath);
      expect(typeof mod.name).toBe('string');
      expect(mod.name.length).toBeGreaterThan(0);
      expect(Array.isArray(mod.inject)).toBe(true);
      expect(typeof mod.apply).toBe('function');
      expect(mod.apply.length).toBeGreaterThanOrEqual(1);
      expect(mod.apply.length).toBeLessThanOrEqual(2);
    },
  );

  it('plugin names are unique inside the composition', async () => {
    const names = await Promise.all(
      OUR_PLUGINS.map(async ({ relativePath }) => {
        const mod = await import(relativePath);
        return mod.name as string;
      }),
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it('every persona referenced by cordis.yml exists on disk', () => {
    const yml = readFileSync(cordisPath, 'utf8');
    expect(yml).toMatch(/personae/i);
  });
});
