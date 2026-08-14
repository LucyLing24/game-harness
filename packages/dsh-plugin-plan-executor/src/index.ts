/**
 * plan-executor cordis plugin.
 *
 * Owns one PlanExecutor for the process. Wires:
 *   • ctx.personae     → PersonaLookup
 *   • ctx.subagents    → SubagentRunner (default spawn provider)
 *   • ctx.judge        → JudgeRunner
 *   • cordis event bus → EventSink (step/judge/worker events)
 *   • cordis event bus → route/updated listener (kicks a plan)
 *
 * The DAG-walking logic lives in ./executor and has no cordis dep.
 *
 * @module @game-harness/dsh-plugin-plan-executor
 */

import type { Context } from '@deepseek-ai/cordis';
import type { PlanStep, ReviewDecision } from '@game-harness/shared';
import type {
  JudgeVerdictEvent,
  RouteUpdatedEvent,
  StepUpdatedEvent,
  WorkerStatusEvent,
} from '@game-harness/dsh-events';
import type { JudgeService } from '@game-harness/dsh-plugin-judge-external';
import type { PersonaRegistry } from '@game-harness/dsh-plugin-persona-registry';
import {
  PlanExecutor,
  type EventSink,
  type ExecutorConfig,
  type PlanLoopbackPayload,
  type SubagentRunRequest,
  type SubagentRunResult,
  type SubagentRunner,
} from './executor.js';

export { PlanExecutor } from './executor.js';
export type {
  ExecutorConfig,
  EventSink,
  SubagentRunner,
  SubagentRunRequest,
  SubagentRunResult,
  PlanLoopbackPayload,
  PersonaLookup,
} from './executor.js';

// ─── Public service — what the bridge / other plugins can call ───

export interface PlanExecutorService {
  /** Resolve a human-review decision for a blocked step. */
  resolveReview(stepId: string, decision: ReviewDecision): void;
  /** Snapshot of current plan state (for bridge projection / debugging). */
  listSteps(): PlanStep[];
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    planExecutor: PlanExecutorService;
  }
}

// ─── Config ───────────────────────────────────────────────────────

export interface Config extends ExecutorConfig {
  /** Name of the subagent provider to use (matches dsh-subagent providers). Default 'spawn'. */
  subagentProvider?: string;
}

export const name = 'game-harness-plan-executor';
export const inject = ['subagents', 'personae', 'judge'];

// ─── Plugin ───────────────────────────────────────────────────────

export function apply(ctx: Context, config: Config = {}): void {
  const provider = config.subagentProvider ?? 'spawn';

  const personae: PersonaRegistry = (
    ctx as unknown as { personae: PersonaRegistry }
  ).personae;
  const judgeService: JudgeService = (
    ctx as unknown as { judge: JudgeService }
  ).judge;

  const runner: SubagentRunner = {
    async run(request: SubagentRunRequest): Promise<SubagentRunResult> {
      // ctx.subagents.start returns a run whose result carries the
      // child's final assistant text + tool activity. See
      // @deepseek-ai/dsh-subagent for the shape.
      const startedAt = Date.now();
      // NOTE: The exact shape of SubagentStartRequest depends on the
      // installed subagent provider. We keep the invocation minimal —
      // full persona / toolFilter wiring is Phase 8's integration
      // concern once we can smoke-test end-to-end.
      const start = ctx.subagents as unknown as {
        start(
          name: string,
          request: {
            label: string;
            signal: AbortSignal;
            prompt: string;
            persona?: { text: string; complete?: boolean };
            toolFilter?: (name: string) => boolean;
            agentOptions?: { provider?: string; model?: string };
          },
        ): Promise<{
          result: Promise<{
            reply?: string;
            tools?: SubagentRunResult['tools'];
            iterations?: number;
          }>;
        }>;
      };
      const run = await start.start(provider, {
        label: `${request.persona.id}: ${request.stepId}`,
        signal: request.signal,
        prompt: request.brief,
        persona: {
          text: request.persona.systemPrompt,
          complete: true,
        },
        toolFilter: (name: string) => request.persona.tools.includes(name),
        agentOptions: {
          provider: request.persona.provider,
          model: request.persona.model,
        },
      });
      const finalResult = await run.result;
      return {
        reply: finalResult.reply ?? '',
        tools: finalResult.tools ?? [],
        iterations: finalResult.iterations ?? 0,
        latencyMs: Date.now() - startedAt,
      };
    },
  };

  const emit: EventSink = {
    step(e: StepUpdatedEvent) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (ctx as any).emit?.('step/updated', e);
    },
    judge(e: JudgeVerdictEvent) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (ctx as any).emit?.('judge/verdict', e);
    },
    worker(e: WorkerStatusEvent) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (ctx as any).emit?.('worker/status', e);
    },
  };

  const executor = new PlanExecutor(
    personae,
    runner,
    { evaluate: (req) => judgeService.evaluate(req) },
    emit,
    config,
  );

  // Publish the read/decide API.
  const service: PlanExecutorService = {
    resolveReview: (stepId, decision) => executor.resolveReview(stepId, decision),
    listSteps: () => executor.listSteps(),
  };
  ctx.reflect.provide('planExecutor', service);

  // Listen for route/updated to start walking. In real cordis this is
  // ctx.on('route/updated', ...); we spell it out defensively so a
  // context without ctx.on is a no-op (tests inject their own driver).
  const on = (
    ctx as unknown as {
      on?: (evt: string, cb: (e: RouteUpdatedEvent) => void) => () => void;
    }
  ).on;
  if (on) {
    ctx.effect(() =>
      on('route/updated', (e: RouteUpdatedEvent) => {
        void executor.startPlan(e.title, e.steps);
      }),
    );
  }
}

apply.inject = inject;
export default apply;
