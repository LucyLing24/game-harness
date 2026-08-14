/**
 * plan-router — the `route_plan` tool.
 *
 * Planner (the root agent) calls this exactly once per user goal to
 * hand the runtime an abstract DAG (steps + owners + dependsOn), then
 * separately calls `map_generate` to project it onto a hex map.
 *
 * The tool is a pure validator + event emitter — no state, no side
 * effect on ctx.tools registry. Downstream consumers:
 *   • dsh-plugin-plan-executor listens to `route/updated` and walks the DAG
 *   • dsh-plugin-web-transport listens too, projects into ServerEvent
 *
 * @module @game-harness/dsh-plugin-plan-router
 */

import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { RouteStepPayload, RouteUpdatedEvent } from '@game-harness/dsh-events';

export const name = 'game-harness-plan-router';
export const inject = ['tools'];

// Personae the planner is allowed to name as owners. Must stay in sync
// with the persona-registry catalog.
const KNOWN_OWNERS = [
  'scout',
  'writer',
  'coder',
  'designer',
  'analyst',
  'reviewer',
  'publisher',
] as const;
type Owner = (typeof KNOWN_OWNERS)[number];

const OWNER_SET: ReadonlySet<string> = new Set(KNOWN_OWNERS);

// ─── Config ───────────────────────────────────────────────────────

export interface Config {
  toolName?: string;
  emit?: (event: RouteUpdatedEvent) => void;
  /** Max steps per plan. Default 12 (kimi context / display fit). */
  maxSteps?: number;
}

// ─── Testable core ────────────────────────────────────────────────

export interface RouteArgs {
  title: string;
  steps: Array<{
    id: string;
    title: string;
    description?: string;
    owner: string;
    dependsOn: string[];
  }>;
}

export interface ValidatedRoute {
  title: string;
  steps: RouteStepPayload[];
}

/**
 * Validate a plan payload. Rejects:
 *   • empty title / empty step list
 *   • unknown owner
 *   • duplicate step ids
 *   • dependsOn referencing a forward or unknown id (implies cycle)
 *   • plan exceeding maxSteps
 */
export function validateRoute(
  args: RouteArgs,
  maxSteps = 12,
): ValidatedRoute {
  const title = args.title?.trim() ?? '';
  if (!title) throw new Error('route_plan: title is required');
  if (!Array.isArray(args.steps) || args.steps.length === 0) {
    throw new Error('route_plan: steps must be a non-empty array');
  }
  if (args.steps.length > maxSteps) {
    throw new Error(
      `route_plan: too many steps (${args.steps.length} > ${maxSteps})`,
    );
  }
  const ids = new Set<string>();
  const cleaned: RouteStepPayload[] = [];
  for (const raw of args.steps) {
    if (!raw || typeof raw !== 'object') {
      throw new Error('route_plan: step must be an object');
    }
    const id = (raw.id ?? '').trim();
    const t = (raw.title ?? '').trim();
    const owner = (raw.owner ?? '').trim();
    const deps = Array.isArray(raw.dependsOn)
      ? raw.dependsOn.filter((d): d is string => typeof d === 'string')
      : [];
    if (!id) throw new Error('route_plan: step id is required');
    if (!t) throw new Error(`route_plan: step "${id}" title is required`);
    if (!OWNER_SET.has(owner)) {
      throw new Error(
        `route_plan: step "${id}" has unknown owner "${owner}"; must be one of ${KNOWN_OWNERS.join(', ')}`,
      );
    }
    if (ids.has(id)) throw new Error(`route_plan: duplicate step id "${id}"`);
    ids.add(id);
    cleaned.push({
      id,
      title: t,
      description:
        typeof raw.description === 'string' ? raw.description : undefined,
      owner: owner as Owner,
      dependsOn: deps,
    });
  }
  // Cycle / forward-reference check: each dependsOn must reference an
  // id defined EARLIER in the array. This forces the planner to author
  // in topological order.
  const seen = new Set<string>();
  for (const s of cleaned) {
    for (const d of s.dependsOn) {
      if (!seen.has(d)) {
        throw new Error(
          `route_plan: step "${s.id}" depends on unknown or forward id "${d}"`,
        );
      }
    }
    seen.add(s.id);
  }
  return { title, steps: cleaned };
}

// ─── Plugin ───────────────────────────────────────────────────────

export function apply(ctx: Context, config: Config = {}): void {
  const toolName = config.toolName ?? 'route_plan';
  const maxSteps = config.maxSteps ?? 12;
  const emit = config.emit;

  ctx.effect(() =>
    ctx.tools.register(
      defineTool({
        name: toolName,
        description:
          '把用户目标分解为一个 DAG，一次性提交给 runtime。每一步指定 id、title、description、' +
          'owner（scout|writer|coder|designer|analyst|reviewer|publisher）和 dependsOn 前置步骤。' +
          '**只指派谁做什么，不指定 tile 或坐标** —— 视觉映射由 map_generate 单独负责。' +
          '同一 plan 里 step id 唯一，dependsOn 只能引用之前定义过的 step（要求作者按拓扑序写）。',
        parameters: {
          title: {
            type: 'string',
            required: true,
            description: 'One-sentence summary of the whole ask.',
          },
          steps: {
            type: 'array',
            required: true,
            description:
              'Ordered list of steps. dependsOn may only reference earlier ids.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                description: { type: 'string' },
                owner: {
                  type: 'string',
                  required: true,
                  enum: [...KNOWN_OWNERS],
                },
                dependsOn: {
                  type: 'array',
                  required: true,
                  items: { type: 'string' },
                },
              },
            },
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string' },
              stepCount: { type: 'integer' },
              accepted: { type: 'boolean' },
            },
          },
          render(_args, value): ContentBlock[] {
            const v = value as { title: string; stepCount: number };
            return [
              {
                type: 'text',
                text: `Route accepted — "${v.title}" · ${v.stepCount} steps. ` +
                  `Call map_generate next to project onto the map.`,
              },
            ];
          },
        },
        async execute(args) {
          const validated = validateRoute(args as RouteArgs, maxSteps);
          if (emit) {
            emit({
              type: 'route/updated',
              title: validated.title,
              steps: validated.steps,
              emittedAt: Date.now(),
            });
          }
          return {
            title: validated.title,
            stepCount: validated.steps.length,
            accepted: true,
          };
        },
      }),
    ),
  );
}

apply.inject = inject;
export default apply;
