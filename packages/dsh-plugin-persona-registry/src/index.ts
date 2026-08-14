/**
 * Persona registry plugin.
 *
 * Loads every persona directory under a configured root at boot into a
 * frozen catalog. Consumers (executor for `subagents.start` options,
 * judge-external for per-persona verdict thresholds) read from
 * `ctx.personae.get(id)` without touching disk.
 *
 * Directory layout expected under `<root>/<id>/`:
 *   persona.md    — system prompt shown to the model (SOUL-style)
 *   manifest.yml  — { id, name, model, tools, contextWindow, maxToolIters, judgeMode }
 *
 * A malformed manifest fails plugin load loudly with a directory-scoped
 * error so a typo can't degrade one persona to "silently missing".
 *
 * @module @game-harness/dsh-plugin-persona-registry
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Context } from '@deepseek-ai/cordis';

// ─── Public types ─────────────────────────────────────────────────

export type PersonaId =
  | 'planner'
  | 'scout'
  | 'writer'
  | 'coder'
  | 'designer'
  | 'analyst'
  | 'reviewer'
  | 'publisher';

/** Per-persona Judge Agent behaviour override. */
export interface JudgeModeConfig {
  /** Number of Judge samples per verdict (majority vote). Default 1. */
  repeats?: number;
  /** Confidence threshold in [0, 1]. Default 0.5. */
  threshold?: number;
  /**
   * When true, ambiguous verdicts route to human review instead of
   * auto-retry. Default false.
   */
  reviewOnAmbiguous?: boolean;
}

export interface PersonaManifest {
  /** Stable id; must match the directory name. */
  id: PersonaId;
  /** Human-readable label (Chinese OK). */
  name: string;
  /** LLM provider route (matches ctx.llm.registerAdapter names). Default: 'kimi'. */
  provider?: string;
  /** Model id passed to the LLM. Default: 'kimi-k2.6'. */
  model?: string;
  /** Prompt-history window size. Default: 20 turns. */
  contextWindow?: number;
  /** Max tool-call rounds per turn. Default: 16. */
  maxToolIters?: number;
  /** Allowed tool names. Empty [] means "no tools" (rare, e.g. planner). */
  tools: string[];
  /** Optional per-persona Judge config. */
  judgeMode?: JudgeModeConfig;
}

export interface Persona extends PersonaManifest {
  /** Absolute path to persona.md. */
  systemPromptPath: string;
  /** Cached persona.md contents (loaded once at boot). */
  systemPrompt: string;
}

export interface PersonaRegistry {
  /** All personae in load order. */
  list(): readonly Persona[];
  /** Lookup by id; undefined if unknown. */
  get(id: string): Persona | undefined;
  /** Same as get() but throws when missing (call from load-time invariants). */
  require(id: string): Persona;
  /** Configured root directory. */
  readonly root: string;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    personae: PersonaRegistry;
  }
}

// ─── Plugin ────────────────────────────────────────────────────────

export const name = 'game-harness-persona-registry';
export const inject: string[] = [];

export interface Config {
  /**
   * Absolute path (or path relative to process.cwd()) to the personae
   * root. Every direct subdirectory that contains both `persona.md`
   * AND `manifest.yml` becomes a persona.
   */
  root: string;
}

export function apply(ctx: Context, config: Config): void {
  const personae = loadPersonaeFromDir(config.root);
  const registry = createRegistry(config.root, personae);
  // Publish on ctx (cordis convention: assign named service; the
  // enclosing scope owns lifetime).
  (ctx as unknown as { personae: PersonaRegistry }).personae = registry;
}

export default apply;

// ─── Loader (testable in isolation) ───────────────────────────────

export function createRegistry(
  root: string,
  personae: readonly Persona[],
): PersonaRegistry {
  const byId = new Map(personae.map((p) => [p.id, p]));
  return {
    list: () => personae,
    get: (id) => byId.get(id as PersonaId),
    require: (id) => {
      const p = byId.get(id as PersonaId);
      if (!p) {
        throw new Error(
          `PersonaRegistry: unknown persona "${id}"; known: ${[...byId.keys()].join(', ')}`,
        );
      }
      return p;
    },
    root,
  };
}

const KNOWN_IDS: ReadonlySet<PersonaId> = new Set([
  'planner',
  'scout',
  'writer',
  'coder',
  'designer',
  'analyst',
  'reviewer',
  'publisher',
]);

export function loadPersonaeFromDir(root: string): Persona[] {
  const stat = safeStat(root);
  if (!stat || !stat.isDirectory()) {
    throw new Error(
      `PersonaRegistry: personae root does not exist or is not a directory: ${root}`,
    );
  }
  const entries = readdirSync(root, { withFileTypes: true });
  const out: Persona[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = join(root, e.name);
    const soulPath = join(dir, 'persona.md');
    const manifestPath = join(dir, 'manifest.yml');
    if (!fileExists(soulPath) || !fileExists(manifestPath)) continue;
    const persona = parsePersonaFile(dir, e.name);
    out.push(persona);
  }
  // Enforce deterministic load order: match the KNOWN_IDS order so
  // config surfaces (registry.list()) always look the same.
  const order: PersonaId[] = [
    'planner',
    'scout',
    'analyst',
    'writer',
    'coder',
    'designer',
    'reviewer',
    'publisher',
  ];
  out.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return out;
}

function parsePersonaFile(dir: string, dirName: string): Persona {
  const soulPath = join(dir, 'persona.md');
  const manifestPath = join(dir, 'manifest.yml');
  let manifestRaw: unknown;
  try {
    manifestRaw = parseYaml(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `PersonaRegistry: manifest.yml parse failed in ${dir}: ${(err as Error).message}`,
    );
  }
  if (
    typeof manifestRaw !== 'object' ||
    manifestRaw === null ||
    Array.isArray(manifestRaw)
  ) {
    throw new Error(
      `PersonaRegistry: manifest.yml must be an object in ${dir}`,
    );
  }
  const m = manifestRaw as Record<string, unknown>;
  const id = typeof m.id === 'string' ? m.id : dirName;
  if (!KNOWN_IDS.has(id as PersonaId)) {
    throw new Error(
      `PersonaRegistry: unknown persona id "${id}" in ${manifestPath}; must be one of ${[...KNOWN_IDS].join(', ')}`,
    );
  }
  if (id !== dirName) {
    throw new Error(
      `PersonaRegistry: id "${id}" in ${manifestPath} does not match directory name "${dirName}"`,
    );
  }
  const name = typeof m.name === 'string' ? m.name : id;
  const tools = Array.isArray(m.tools)
    ? m.tools.filter((t): t is string => typeof t === 'string')
    : [];
  const provider = typeof m.provider === 'string' ? m.provider : undefined;
  const model = typeof m.model === 'string' ? m.model : undefined;
  const contextWindow =
    typeof m.contextWindow === 'number' ? m.contextWindow : undefined;
  const maxToolIters =
    typeof m.maxToolIters === 'number' ? m.maxToolIters : undefined;
  const judgeMode = parseJudgeMode(m.judgeMode);

  const systemPrompt = readFileSync(soulPath, 'utf8');
  return {
    id: id as PersonaId,
    name,
    provider,
    model,
    contextWindow,
    maxToolIters,
    tools,
    judgeMode,
    systemPromptPath: soulPath,
    systemPrompt,
  };
}

function parseJudgeMode(raw: unknown): JudgeModeConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const m = raw as Record<string, unknown>;
  const repeats = typeof m.repeats === 'number' && m.repeats > 0 ? m.repeats : undefined;
  const threshold =
    typeof m.threshold === 'number' && m.threshold >= 0 && m.threshold <= 1
      ? m.threshold
      : undefined;
  const reviewOnAmbiguous =
    typeof m.reviewOnAmbiguous === 'boolean' ? m.reviewOnAmbiguous : undefined;
  if (
    repeats === undefined &&
    threshold === undefined &&
    reviewOnAmbiguous === undefined
  ) {
    return undefined;
  }
  return { repeats, threshold, reviewOnAmbiguous };
}

function fileExists(p: string): boolean {
  const s = safeStat(p);
  return s !== null && s.isFile();
}

function safeStat(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}
