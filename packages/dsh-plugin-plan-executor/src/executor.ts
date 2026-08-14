// Plan Executor — DSH-independent DAG walker.
//
// This is the semantic port of apps/bridge/src/plan/scheduler.ts. Same
// invariants: owner-parallel loops, event-driven wake, judge inline
// per step, retry / human-review handling, replan cap.
//
// Everything DSH-specific is injected: `SubagentRunner` (spawns the
// child agent, awaits its reply), `JudgeRunner` (calls the daemon),
// `PersonaLookup` (per-owner tools + judgeMode). The cordis plugin
// entry (`./index.ts`) wires them to real ctx.subagents / ctx.judge /
// ctx.personae.
//
// Also drives the "worker/status" and "step/updated" event streams so
// web-transport can project them onto ServerEvent without duplicating
// scheduling logic on the client side.

import { randomUUID } from 'node:crypto';
import type {
  Evaluation,
  NextAction,
  PlanStep,
  ReviewDecision,
  Verdict,
} from '@game-harness/shared';
import type {
  JudgeVerdictEvent,
  RouteStepPayload,
  StepUpdatedEvent,
  WorkerStatus,
  WorkerStatusEvent,
} from '@game-harness/dsh-events';
import type {
  JudgeEvaluationRequest,
  JudgeEvaluationResponse,
} from '@game-harness/dsh-plugin-judge-external';
import type { Persona } from '@game-harness/dsh-plugin-persona-registry';

// ─── Injectable dependencies ──────────────────────────────────────

/** Persona registry lookup — only .get() is needed here. */
export interface PersonaLookup {
  get(id: string): Persona | undefined;
}

/**
 * One sub-agent invocation. The runner spawns a child agent for the
 * requested persona, delivers the brief, waits for the child to
 * finish, and returns a compact summary the executor can hand to
 * Judge.
 */
export interface SubagentRunner {
  run(request: SubagentRunRequest): Promise<SubagentRunResult>;
}

export interface SubagentRunRequest {
  persona: Persona;
  stepId: string;
  brief: string;
  attempt: number;
  /** Cancellation from the executor (retry / plan superseded / user cancel). */
  signal: AbortSignal;
}

export interface SubagentRunResult {
  reply: string;
  /** Compact tool-call summary for Judge; empty when no tools used. */
  tools: Array<{ name: string; ok: boolean; ms: number; argsPreview: string; resultPreview: string }>;
  latencyMs: number;
  iterations: number;
}

/** Judge dependency — direct pass-through to ctx.judge.evaluate. */
export interface JudgeRunner {
  evaluate(request: JudgeEvaluationRequest): Promise<JudgeEvaluationResponse>;
}

/** Emit sink for the executor's session events. In real runtime this
 *  is a thunk over the session log; tests capture into an array. */
export interface EventSink {
  step(e: StepUpdatedEvent): void;
  judge(e: JudgeVerdictEvent): void;
  worker(e: WorkerStatusEvent): void;
}

// ─── Config ───────────────────────────────────────────────────────

export interface ExecutorConfig {
  /** How many attempts per step before we give up. Default 3. */
  maxAttempts?: number;
  /**
   * Consecutive replan cap — once the plan agent has resubmitted this
   * many times without a fresh user prompt in between, we stop looping
   * back so a stubborn plan can't burn tokens.
   * Default 3.
   */
  maxReplan?: number;
  /** Called with the final plan summary when the DAG settles. */
  onPlanFinished?: (payload: PlanLoopbackPayload) => Promise<void> | void;
}

export interface PlanLoopbackPayload {
  title: string;
  outcome: 'done' | 'blocked';
  steps: Array<{
    id: string;
    title: string;
    owner: string;
    status: string;
    verdict?: string;
    reply?: string;
  }>;
}

// ─── Executor ─────────────────────────────────────────────────────

const DEFAULT_MAX_ATTEMPTS = 3;

export class PlanExecutor {
  private steps = new Map<string, PlanStep>();
  private title = '';
  private currentToken = 0;
  private running = false;
  private reviewWaiters = new Map<string, (d: ReviewDecision) => void>();
  // Buffer for review decisions that arrive BEFORE the executor parks
  // on waitForReview. The runStep loop:
  //     patch(blocked) → waitForReview → resolve → continue → patch(running)…
  //     patch(judging) → patch(blocked) again → waitForReview again
  // has a microtask gap after `resolve`: an eager caller (e.g. a Playwright
  // test polling for blocked without inter-round sleeps) can call
  // resolveReview() while the executor is BETWEEN park attempts and lose
  // the decision. We buffer here so the next waitForReview finds it.
  private pendingReviewDecisions = new Map<string, ReviewDecision>();
  private wakeListeners = new Set<() => void>();

  constructor(
    private readonly personae: PersonaLookup,
    private readonly runner: SubagentRunner,
    private readonly judge: JudgeRunner,
    private readonly emit: EventSink,
    private readonly config: ExecutorConfig = {},
  ) {}

  /** Fed by the `route/updated` event listener in the plugin apply(). */
  async startPlan(title: string, rawSteps: RouteStepPayload[]): Promise<void> {
    if (this.running) {
      // Unblock any parked review waiters so the old run can unwind.
      // Do NOT touch `cancelled` — supersession is signalled by the
      // token bump below, which every hot loop compares against its
      // captured myToken. Sharing one boolean would race: we'd set it
      // true, then reset false, and old code that observed it later
      // would think it was never cancelled.
      for (const [, resolve] of this.reviewWaiters) resolve('rejected');
      this.reviewWaiters.clear();
      this.fireWake();
    }
    const myToken = ++this.currentToken;
    const now = Date.now();
    this.title = title;
    this.steps.clear();
    for (const s of rawSteps) {
      const step: PlanStep = {
        id: s.id,
        title: s.title,
        description: s.description,
        owner: s.owner,
        dependsOn: s.dependsOn,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
        attempt: 0,
      };
      this.steps.set(step.id, step);
      // Emit every step as pending so consumers see the DAG immediately.
      this.emit.step({ type: 'step/updated', step, emittedAt: now });
    }
    this.running = true;
    try {
      await this.driveLoop(myToken);
    } finally {
      if (this.currentToken === myToken) {
        this.running = false;
        await this.emitLoopback();
      }
    }
  }

  /** Called when the user approves / rejects a REVIEW-blocked step. */
  resolveReview(stepId: string, decision: ReviewDecision): void {
    const w = this.reviewWaiters.get(stepId);
    if (w) {
      this.reviewWaiters.delete(stepId);
      w(decision);
    } else {
      // Buffer: the executor may not have parked yet (post-continue,
      // pre-park). The next waitForReview will consume this.
      this.pendingReviewDecisions.set(stepId, decision);
    }
  }

  /** Direct read for tests / bridge projection. */
  listSteps(): PlanStep[] {
    return [...this.steps.values()];
  }

  // ─── DAG walking ────────────────────────────────────────────────

  private async driveLoop(myToken: number): Promise<void> {
    const owners = new Set([...this.steps.values()].map((s) => s.owner));
    if (owners.size === 0) return;
    await Promise.all([...owners].map((o) => this.ownerLoop(o, myToken)));
  }

  private isSuperseded(myToken: number): boolean {
    return this.currentToken !== myToken;
  }

  private async ownerLoop(owner: string, myToken: number): Promise<void> {
    while (!this.isSuperseded(myToken)) {
      const steps = [...this.steps.values()];
      const owned = steps.filter((s) => s.owner === owner);
      if (owned.length === 0) return;
      if (owned.every((s) => s.status === 'done')) return;
      // All owned are terminal (done OR blocked). runStep owns the review
      // waiting itself while it's alive; if we're here after runStep
      // returned, blocked means "unrecoverable / max attempts hit /
      // executor-side error / cancelled" and we exit the owner loop.
      // Waiting again would double-park on the same review-waiter map
      // and hang forever.
      if (owned.every((s) => s.status === 'done' || s.status === 'blocked')) {
        return;
      }
      const ready = this.pickReady(owner, steps);
      if (!ready) {
        // No step to run right now (cross-owner dependency); park
        // until any step completes OR supersession.
        await Promise.race([this.waitForWake(), this.waitForSupersession(myToken)]);
        continue;
      }
      await this.runStep(ready, myToken);
    }
  }

  private pickReady(owner: string, steps: PlanStep[]): PlanStep | null {
    const doneIds = new Set(
      steps.filter((s) => s.status === 'done').map((s) => s.id),
    );
    for (const s of steps) {
      if (s.owner !== owner) continue;
      if (s.status !== 'pending' && s.status !== 'ready') continue;
      if (s.dependsOn.every((d) => doneIds.has(d))) return s;
    }
    return null;
  }

  private async runStep(step: PlanStep, myToken: number): Promise<void> {
    const persona = this.personae.get(step.owner);
    if (!persona) {
      this.patch(step.id, {
        status: 'blocked',
        bubbleText: `unknown persona "${step.owner}"`,
      });
      return;
    }
    const maxAttempts = this.config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    let attempt = step.attempt;
    let lastVerdict: Verdict | undefined;

    while (attempt < maxAttempts && !this.isSuperseded(myToken)) {
      attempt++;
      this.patch(step.id, {
        status: 'running',
        startedAt: Date.now(),
        attempt,
        bubbleText: `working on ${step.title}`,
      });
      this.emit.worker({
        type: 'worker/status',
        agentId: step.owner,
        status: 'thinking',
        currentStepId: step.id,
        emittedAt: Date.now(),
      });

      let result: SubagentRunResult;
      try {
        result = await this.runner.run({
          persona,
          stepId: step.id,
          brief: this.brief(step),
          attempt,
          signal: this.abortSignalFor(myToken),
        });
      } catch (err) {
        this.patch(step.id, {
          status: 'blocked',
          bubbleText: `error · needs your call`,
        });
        const decision = await this.waitForReview(step.id);
        if (decision === 'approved') {
          this.patch(step.id, { status: 'done', completedAt: Date.now() });
          return;
        }
        continue;
      }

      this.patch(step.id, { status: 'judging', bubbleText: 'judge reviewing…' });
      this.emit.worker({
        type: 'worker/status',
        agentId: step.owner,
        status: 'executing',
        currentStepId: step.id,
        emittedAt: Date.now(),
      });
      const evaluation = await this.judgeStep(step, attempt, result, persona);

      // Emit the verdict event so web-transport can project it.
      this.emit.judge({
        type: 'judge/verdict',
        evaluation,
        emittedAt: Date.now(),
      });

      if (evaluation.outcome === 'succeeded') {
        lastVerdict = evaluation.verdict;
        const needsReview =
          evaluation.requiresHumanReview === true ||
          evaluation.verdict === 'REVIEW';
        if (
          !needsReview &&
          (evaluation.nextAction === 'CONTINUE' ||
            evaluation.nextAction === 'CONTINUE_WITH_LOG')
        ) {
          this.patch(step.id, {
            status: 'done',
            completedAt: Date.now(),
            evaluationId: evaluation.id,
            bubbleText: `${evaluation.verdict} · ${Math.round((evaluation.confidence ?? 0) * 100)}%`,
          });
          this.emit.worker({
            type: 'worker/status',
            agentId: step.owner,
            status: 'done',
            emittedAt: Date.now(),
          });
          return;
        }
        if (needsReview) {
          this.patch(step.id, {
            status: 'blocked',
            evaluationId: evaluation.id,
            bubbleText: `${evaluation.verdict} · needs your call`,
          });
          const decision = await this.waitForReview(step.id);
          if (decision === 'approved') {
            this.patch(step.id, {
              status: 'done',
              completedAt: Date.now(),
              bubbleText: 'approved by you',
            });
            return;
          }
          continue; // rejected → retry
        }
        if (
          evaluation.nextAction === 'RETRY_STEP' ||
          evaluation.nextAction === 'REPAIR_EXECUTION'
        ) {
          continue; // loop for another attempt
        }
      } else {
        // Judge daemon failed — park for human decision.
        this.patch(step.id, {
          status: 'blocked',
          evaluationId: evaluation.id,
          bubbleText: 'judge failed · needs your call',
        });
        const decision = await this.waitForReview(step.id);
        if (decision === 'approved') {
          this.patch(step.id, { status: 'done', completedAt: Date.now() });
          return;
        }
        continue;
      }
    }
    this.patch(step.id, {
      status: 'blocked',
      bubbleText: `blocked after ${attempt} attempts${lastVerdict ? ' · ' + lastVerdict : ''}`,
    });
  }

  private brief(step: PlanStep): string {
    return [
      `[step ${step.id}] ${step.title}`,
      step.description ?? '',
      step.dependsOn.length ? `Depends on: ${step.dependsOn.join(', ')}` : '',
      '完成后一句话总结你的产出（bridge 会自动送 Judge 评审）。',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private abortSignalFor(myToken: number): AbortSignal {
    const ctl = new AbortController();
    if (this.isSuperseded(myToken)) {
      ctl.abort();
      return ctl.signal;
    }
    const listener = () => {
      if (this.isSuperseded(myToken)) ctl.abort();
    };
    this.wakeListeners.add(listener);
    return ctl.signal;
  }

  private async judgeStep(
    step: PlanStep,
    attempt: number,
    result: SubagentRunResult,
    persona: Persona,
  ): Promise<EvaluationRecord> {
    const evaluationId = `eval-${randomUUID()}`;
    const requestedAt = Date.now();
    const req: JudgeEvaluationRequest = {
      mode: 'joint',
      input: {
        run_id: step.id,
        step_id: `${step.id}-a${attempt}`,
        agent_id: step.owner,
        attempt_index: attempt,
        task_goal: this.title || step.title,
        plan_step: step.title,
        expected_state: [
          {
            criterion_id: 'step_completed',
            description:
              step.description ??
              'The sub-agent produced a substantive reply for this step.',
          },
        ],
        previous_state: { depends_on: step.dependsOn },
        action: {
          message: step.description ?? step.title,
          tools_used: result.tools.map((t) => t.name).join(', ') || 'none',
          iterations: result.iterations,
        },
        observation: {
          reply: result.reply,
          has_reply: Boolean(result.reply),
          tool_count: result.tools.length,
          tool_failures: result.tools.filter((t) => !t.ok).length,
          tool_calls: result.tools.map((t) => ({
            name: t.name,
            ok: t.ok,
            ms: t.ms,
            args_preview: t.argsPreview,
            result_preview: t.resultPreview,
          })),
        },
        repeats: persona.judgeMode?.repeats,
        confidence_threshold: persona.judgeMode?.threshold,
      },
    };
    const response = await this.judge.evaluate(req);
    const completedAt = Date.now();
    return this.recordEvaluation(evaluationId, requestedAt, completedAt, step, attempt, response);
  }

  private recordEvaluation(
    id: string,
    requestedAt: number,
    completedAt: number,
    step: PlanStep,
    attempt: number,
    response: JudgeEvaluationResponse,
  ): EvaluationRecord {
    if (response.status === 'failed') {
      return {
        outcome: 'failed',
        id,
        errorCode: response.error.code,
        errorMessage: response.error.message,
        evaluation: {
          id,
          agentId: step.owner,
          taskId: step.id,
          taskTitle: step.title,
          requestedAt,
          completedAt,
          outcome: 'failed',
          errorCode: response.error.code,
          errorMessage: response.error.message,
          attempt,
        } as Evaluation,
      };
    }
    const r = response.result;
    const verdict = r.verdict as Verdict;
    const nextAction = r.next_action as NextAction;
    const isReview = nextAction === 'HUMAN_REVIEW' || verdict === 'REVIEW';
    const ev: Evaluation = {
      id,
      agentId: step.owner,
      taskId: step.id,
      taskTitle: step.title,
      requestedAt,
      completedAt,
      outcome: 'succeeded',
      verdict,
      nextAction,
      confidence: r.confidence,
      progressScore: r.progress_score,
      reasonCode: r.reason_code,
      instruction: r.directive?.instruction,
      advancePlan: r.directive?.advance_plan,
      requiresHumanReview: r.directive?.requires_human_review,
      evidence: r.evidence,
      reviewDecision: isReview ? 'pending' : undefined,
      attempt,
    };
    return {
      outcome: 'succeeded',
      id,
      verdict,
      nextAction,
      confidence: r.confidence,
      requiresHumanReview: r.directive?.requires_human_review,
      instruction: r.directive?.instruction,
      evaluation: ev,
    };
  }

  // ─── Wake plumbing ─────────────────────────────────────────────

  private fireWake(): void {
    const listeners = [...this.wakeListeners];
    this.wakeListeners.clear();
    for (const fn of listeners) fn();
  }

  private waitForWake(): Promise<void> {
    return new Promise((resolve) => {
      this.wakeListeners.add(resolve);
    });
  }

  private waitForSupersession(myToken: number): Promise<void> {
    return new Promise((resolve) => {
      const tick = () => {
        if (this.isSuperseded(myToken)) resolve();
        else setTimeout(tick, 1000);
      };
      tick();
    });
  }

  private waitForReview(stepId: string): Promise<ReviewDecision> {
    // Consume any buffered decision first (see pendingReviewDecisions).
    const buffered = this.pendingReviewDecisions.get(stepId);
    if (buffered !== undefined) {
      this.pendingReviewDecisions.delete(stepId);
      return Promise.resolve(buffered);
    }
    return new Promise((resolve) => {
      this.reviewWaiters.set(stepId, resolve);
    });
  }

  // ─── Step mutation ─────────────────────────────────────────────

  private patch(id: string, patch: Partial<PlanStep>): void {
    const cur = this.steps.get(id);
    if (!cur) return;
    const next: PlanStep = { ...cur, ...patch, updatedAt: Date.now() };
    this.steps.set(id, next);
    this.emit.step({ type: 'step/updated', step: next, emittedAt: Date.now() });
    if (next.status === 'done') this.fireWake();
  }

  // ─── Loopback ──────────────────────────────────────────────────

  private async emitLoopback(): Promise<void> {
    if (!this.config.onPlanFinished) return;
    const steps = [...this.steps.values()];
    if (steps.length === 0) return;
    const anyBlocked = steps.some((s) => s.status === 'blocked');
    const allDone = steps.every((s) => s.status === 'done');
    if (!anyBlocked && !allDone) return;
    await this.config.onPlanFinished({
      title: this.title,
      outcome: allDone ? 'done' : 'blocked',
      steps: steps.map((s) => ({
        id: s.id,
        title: s.title,
        owner: s.owner,
        status: s.status,
        verdict: undefined, // executor doesn't cache verdicts on the step; observers can join
        reply: undefined,
      })),
    });
  }
}

// ─── Success / failure record returned from judgeStep ────────────

interface EvaluationRecordBase {
  id: string;
  outcome: 'succeeded' | 'failed';
  evaluation: Evaluation;
}
interface EvaluationRecordSucceeded extends EvaluationRecordBase {
  outcome: 'succeeded';
  verdict: Verdict;
  nextAction: NextAction;
  confidence?: number;
  requiresHumanReview?: boolean;
  instruction?: string;
}
interface EvaluationRecordFailed extends EvaluationRecordBase {
  outcome: 'failed';
  errorCode?: string;
  errorMessage?: string;
}
type EvaluationRecord = EvaluationRecordSucceeded | EvaluationRecordFailed;

// Re-exports for consumers (executor cordis plugin, tests).
export type {
  WorkerStatus,
  RouteStepPayload,
  StepUpdatedEvent,
  JudgeVerdictEvent,
  WorkerStatusEvent,
};
