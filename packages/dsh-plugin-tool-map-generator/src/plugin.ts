/**
 * Cordis plugin: register the `map_generate` tool.
 *
 * The tool takes an abstract DAG (steps with owner + dependsOn) and
 * returns a hex-map projection (tile ids + coordinates + edges). The
 * Planner is expected to call this once per route right after it
 * finalizes the abstract DAG.
 *
 * Emits one `map/projected` custom session event per successful solve
 * so the executor plugin can drive DAG walking off the same signal.
 *
 * The pure solver lives in `./solver` with zero DSH dependency, so the
 * constraint logic is unit-testable in isolation from cordis boot.
 *
 * @module @game-harness/dsh-plugin-tool-map-generator
 */

import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { MapProjectedEvent } from '@game-harness/shared';
import { solve, type Route, type MapProjection } from './solver.js';

// Re-exports so consumers can `import { solve } from '@game-harness/dsh-plugin-tool-map-generator'`
// or reach the pure solver via the `./solver` sub-export.
export { solve, layerByDepth, GEOMETRY } from './solver.js';
export type {
  Route,
  RouteStep,
  MapProjection,
  PlacedTile,
  ProjectedEdge,
  SolveOptions,
} from './solver.js';
export { TILE_CATALOG, TILES_BY_PHASE, phaseForDepth } from './tiles.js';
export type { Phase, PersonaId, TileMeta } from './tiles.js';

export const name = 'game-harness-tool-map-generator';
export const inject = ['tools'];

// ─── Config ────────────────────────────────────────────────────────

export interface Config {
  /** Tool name presented to the model. Defaults to `map_generate`. */
  toolName?: string;
  /**
   * When true, publish a `map/projected` session event alongside the
   * tool's returned value. Default true.
   */
  emitSessionEvent?: boolean;
  /**
   * Optional session-event sink. Real DSH mounts inject the session
   * emitter through cordis; tests pass a capture function here.
   */
  emit?: (event: MapProjectedEvent) => void;
}

// ─── Plugin entry ─────────────────────────────────────────────────

export function apply(ctx: Context, config: Config = {}): void {
  const toolName = config.toolName ?? 'map_generate';
  const emitSessionEvent = config.emitSessionEvent ?? true;
  const emit = config.emit;

  ctx.effect(() =>
    ctx.tools.register(
      defineTool({
        name: toolName,
        description:
          '把一个抽象的 route（步骤 DAG）投影成六边形地图布局。' +
          '输入 route.steps 里每一步只需要 id/title/owner/dependsOn（可选 description），' +
          '不需要指定 tile 或坐标。返回每一步的 tile id、xy 坐标、以及连线信息 —— ' +
          'Planner 在提交 route_plan 之后必须调用这个工具一次，把逻辑计划变成可视化地图。',
        parameters: {
          route: {
            type: 'object',
            required: true,
            description: 'The abstract DAG produced by the planner.',
            additionalProperties: false,
            properties: {
              title: {
                type: 'string',
                required: true,
                description: 'Short plan title, shown as legend prefix.',
              },
              steps: {
                type: 'array',
                required: true,
                description:
                  'One entry per step. Order matters for tie-breaking on same depth rows.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string', required: true },
                    title: { type: 'string', required: true },
                    owner: {
                      type: 'string',
                      required: true,
                      description:
                        'One of scout | writer | designer | analyst | reviewer | publisher | coder | planner.',
                    },
                    dependsOn: {
                      type: 'array',
                      required: true,
                      items: { type: 'string' },
                    },
                    description: { type: 'string' },
                  },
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
              legend: { type: 'string' },
              tiles: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string' },
                    tile: { type: 'string' },
                    x: { type: 'number' },
                    y: { type: 'number' },
                    depth: { type: 'integer' },
                    phase: { type: 'integer' },
                    ownerMatched: { type: 'boolean' },
                  },
                },
              },
              edges: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    from: { type: 'string' },
                    to: { type: 'string' },
                    kind: { type: 'string' },
                  },
                },
              },
              stats: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  totalScore: { type: 'number' },
                  reusedTiles: { type: 'integer' },
                  ownerMismatched: { type: 'integer' },
                },
              },
            },
          },
          render(_args, value): ContentBlock[] {
            const v = value as MapProjection;
            const summary =
              `Map projected · ${v.tiles.length} tile${v.tiles.length === 1 ? '' : 's'}` +
              ` · ${v.stats.reusedTiles} reused · ${v.stats.ownerMismatched} owner-mismatched\n` +
              v.legend;
            return [{ type: 'text', text: summary }];
          },
        },
        async execute(args) {
          const route = args.route as Route;
          const projection = solve(route);
          if (emitSessionEvent && emit) {
            emit({
              type: 'map/projected',
              routeTitle: route.title,
              tiles: projection.tiles.map((t) => ({
                id: t.id,
                tile: t.tile,
                x: t.x,
                y: t.y,
                depth: t.depth,
                phase: t.phase,
                ownerMatched: t.ownerMatched,
              })),
              edges: projection.edges,
              legend: projection.legend,
              emittedAt: Date.now(),
            });
          }
          return projection as unknown as import('@deepseek-ai/dsh-tools').JsonValue;
        },
      }),
    ),
  );
}

apply.inject = inject;
export default apply;

// ─── Testing surface ──────────────────────────────────────────────
// Exported for tests that want to drive the tool's execute() body
// without booting cordis. The plugin body above wraps this into a
// defineTool()/register() call.

export interface ExecuteMapGenerateArgs {
  route: Route;
}

export function executeMapGenerate(args: ExecuteMapGenerateArgs): MapProjection {
  return solve(args.route);
}
