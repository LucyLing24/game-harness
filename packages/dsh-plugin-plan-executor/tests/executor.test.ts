import { describe, it, expect } from 'vitest';
import type {
  JudgeVerdictEvent,
  RouteStepPayload,
  StepUpdatedEvent,
  WorkerStatusEvent,
} from '@game-harness/dsh-events';
import type {
  JudgeEvaluationRequest,
  JudgeEvaluationResponse,
} from '@game-harness/dsh-plugin-judge-external';
import type { Persona } from '@game-harness/dsh-plugin-persona-registry';
import {
  PlanExecutor,
  type EventSink,
  type PersonaLookup,
  type SubagentRunRequest,
  type SubagentRunResult,
  type SubagentRunner,
} from '../src/executor';

// ─── Fakes ────────────────────────────────────────────────────────

function fakePersona(id: string): Persona {
  return {
    id: id as Persona['id'],
    name: id,
    provider: 'kimi',
    model: 'kimi-k2.6',
    tools: [],
    systemPromptPath: `/tmp/${id}/persona.md`,
    systemPrompt: `# ${id}`,
    judgeMode: undefined,
  };
}

function fakePersonaLookup(ids: string[]): PersonaLookup {
  const byId = new Map(ids.map((id) => [id, fakePersona(id)]));
  return { get: (id) => byId.get(id) };
}

function fakeRunner(replies: Record<string, string> = {}): SubagentRunner {
  return {
    async run(req: SubagentRunRequest): Promise<SubagentRunResult> {
      return {
        reply: replies[req.persona.id] ?? `${req.persona.id} handled ${req.stepId}`,
        tools: [],
        iterations: 1,
        latencyMs: 5,
      };
    },
  };
}

function judgeAlwaysPass() {
  return {
    async evaluate(_req: JudgeEvaluationRequest): Promise<JudgeEvaluationResponse> {
      return {
        status: 'succeeded',
        result: {
          evaluation_id: 'ev-fake',
          verdict: 'PASS',
          next_action: 'CONTINUE',
          confidence: 1,
          progress_score: 1,
          alignment_level: 3,
          reason_code: 'NONE',
          evidence: [],
          directive: {
            action: 'CONTINUE',
            advance_plan: true,
            requires_human_review: false,
            target_step_id: null,
            instruction: 'ok',
          },
        },
      };
    },
  };
}

function judgeAlwaysReview() {
  return {
    async evaluate(_req: JudgeEvaluationRequest): Promise<JudgeEvaluationResponse> {
      return {
        status: 'succeeded',
        result: {
          evaluation_id: 'ev-fake',
          verdict: 'REVIEW',
          next_action: 'HUMAN_REVIEW',
          confidence: 0.4,
          progress_score: 0.4,
          alignment_level: 2,
          reason_code: 'EVIDENCE_CONFLICT',
          evidence: ['conflict'],
          directive: {
            action: 'HUMAN_REVIEW',
            advance_plan: false,
            requires_human_review: true,
            target_step_id: null,
            instruction: 'pause',
          },
        },
      };
    },
  };
}

function captureSink() {
  const step: StepUpdatedEvent[] = [];
  const judge: JudgeVerdictEvent[] = [];
  const worker: WorkerStatusEvent[] = [];
  const sink: EventSink = {
    step: (e) => step.push(e),
    judge: (e) => judge.push(e),
    worker: (e) => worker.push(e),
  };
  return { sink, step, judge, worker };
}

const route = (steps: RouteStepPayload[]): RouteStepPayload[] => steps;

// ─── Tests ────────────────────────────────────────────────────────

describe('PlanExecutor — linear DAG', () => {
  it('walks a linear plan top-down and marks every step done', async () => {
    const { sink, step: stepEvents } = captureSink();
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout', 'writer']),
      fakeRunner(),
      judgeAlwaysPass(),
      sink,
      { maxAttempts: 1 },
    );
    await ex.startPlan(
      'linear',
      route([
        { id: 's1', title: 'Find', owner: 'scout', dependsOn: [] },
        { id: 's2', title: 'Draft', owner: 'writer', dependsOn: ['s1'] },
      ]),
    );
    const steps = ex.listSteps();
    expect(steps.every((s) => s.status === 'done')).toBe(true);
    // Each step went through at least: pending → running → judging → done.
    const forS1 = stepEvents
      .filter((e) => e.step.id === 's1')
      .map((e) => e.step.status);
    expect(forS1).toContain('running');
    expect(forS1).toContain('judging');
    expect(forS1[forS1.length - 1]).toBe('done');
  });

  it('respects dependsOn: s2 does not start until s1 is done', async () => {
    const { sink } = captureSink();
    const runOrder: string[] = [];
    const runner: SubagentRunner = {
      async run(req) {
        runOrder.push(req.stepId);
        return {
          reply: 'ok',
          tools: [],
          iterations: 1,
          latencyMs: 1,
        };
      },
    };
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout', 'writer']),
      runner,
      judgeAlwaysPass(),
      sink,
      { maxAttempts: 1 },
    );
    await ex.startPlan(
      'linear',
      route([
        { id: 's1', title: 'A', owner: 'scout', dependsOn: [] },
        { id: 's2', title: 'B', owner: 'writer', dependsOn: ['s1'] },
      ]),
    );
    expect(runOrder).toEqual(['s1', 's2']);
  });
});

describe('PlanExecutor — parallel dispatch across owners', () => {
  it('runs same-depth cross-owner steps in parallel', async () => {
    const { sink } = captureSink();
    let concurrent = 0;
    let maxConcurrent = 0;
    const runner: SubagentRunner = {
      async run() {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 20));
        concurrent--;
        return { reply: 'ok', tools: [], iterations: 1, latencyMs: 20 };
      },
    };
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout', 'analyst', 'writer']),
      runner,
      judgeAlwaysPass(),
      sink,
      { maxAttempts: 1 },
    );
    await ex.startPlan(
      't',
      route([
        { id: 'a', title: 'Recon', owner: 'scout', dependsOn: [] },
        { id: 'b', title: 'Analyse', owner: 'analyst', dependsOn: [] },
        { id: 'c', title: 'Write', owner: 'writer', dependsOn: ['a', 'b'] },
      ]),
    );
    // scout + analyst both at depth 0 → should run concurrently.
    expect(maxConcurrent).toBeGreaterThanOrEqual(2);
  });

  it('cross-owner wake fires within tens of ms (event-driven, not polling)', async () => {
    const { sink } = captureSink();
    const started = Date.now();
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout', 'writer']),
      fakeRunner(),
      judgeAlwaysPass(),
      sink,
      { maxAttempts: 1 },
    );
    await ex.startPlan(
      't',
      route([
        { id: 's1', title: 'Root', owner: 'scout', dependsOn: [] },
        { id: 's2', title: 'A', owner: 'writer', dependsOn: ['s1'] },
        { id: 's3', title: 'B', owner: 'writer', dependsOn: ['s1'] },
      ]),
    );
    const ms = Date.now() - started;
    expect(ms).toBeLessThan(400);
    expect(ex.listSteps().every((s) => s.status === 'done')).toBe(true);
  });
});

describe('PlanExecutor — review path', () => {
  it('parks in blocked on REVIEW verdict, then user approval → done', async () => {
    const { sink } = captureSink();
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout']),
      fakeRunner(),
      judgeAlwaysReview(),
      sink,
      { maxAttempts: 1 },
    );
    const run = ex.startPlan(
      't',
      route([{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }]),
    );
    // Wait for blocked state.
    for (let i = 0; i < 50; i++) {
      if (ex.listSteps()[0]?.status === 'blocked') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(ex.listSteps()[0]!.status).toBe('blocked');
    ex.resolveReview('s1', 'approved');
    await run;
    expect(ex.listSteps()[0]!.status).toBe('done');
  });

  it('rejected REVIEW retries up to maxAttempts before giving up', async () => {
    const { sink } = captureSink();
    let attempts = 0;
    const runner: SubagentRunner = {
      async run() {
        attempts++;
        return { reply: 'x', tools: [], iterations: 1, latencyMs: 1 };
      },
    };
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout']),
      runner,
      judgeAlwaysReview(),
      sink,
      { maxAttempts: 2 },
    );
    const run = ex.startPlan(
      't',
      route([{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }]),
    );
    // First attempt lands in blocked → user rejects → second attempt
    // also lands in blocked → user rejects → executor exhausts attempts.
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 50; i++) {
        if (ex.listSteps()[0]?.status === 'blocked') break;
        await new Promise((r) => setTimeout(r, 10));
      }
      ex.resolveReview('s1', 'rejected');
    }
    await run;
    // Step ends blocked (max attempts exhausted).
    expect(ex.listSteps()[0]!.status).toBe('blocked');
    expect(attempts).toBe(2);
  });
});

describe('PlanExecutor — supersession + loopback', () => {
  it('starting a new plan cancels an in-flight review-blocked plan', async () => {
    const { sink } = captureSink();
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout', 'writer']),
      fakeRunner(),
      judgeAlwaysReview(),
      sink,
      { maxAttempts: 2 },
    );
    const runA = ex.startPlan(
      'A',
      route([{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }]),
    );
    // Wait for A to block.
    for (let i = 0; i < 50; i++) {
      if (ex.listSteps()[0]?.status === 'blocked') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    // Supersede.
    const runB = ex.startPlan(
      'B',
      route([{ id: 'b1', title: 'B', owner: 'writer', dependsOn: [] }]),
    );
    await runA;
    // Resolve B's block so it can finish.
    for (let i = 0; i < 50; i++) {
      if (ex.listSteps().find((s) => s.id === 'b1')?.status === 'blocked') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    ex.resolveReview('b1', 'approved');
    await runB;
    const bs = ex.listSteps();
    expect(bs.find((s) => s.id === 'b1')?.status).toBe('done');
  });

  it('fires onPlanFinished with outcome=done on all-good plan', async () => {
    const { sink } = captureSink();
    const captured: unknown[] = [];
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout', 'writer']),
      fakeRunner(),
      judgeAlwaysPass(),
      sink,
      {
        maxAttempts: 1,
        onPlanFinished: (p) => {
          captured.push(p);
        },
      },
    );
    await ex.startPlan(
      'demo',
      route([
        { id: 's1', title: 'A', owner: 'scout', dependsOn: [] },
        { id: 's2', title: 'B', owner: 'writer', dependsOn: ['s1'] },
      ]),
    );
    expect(captured).toHaveLength(1);
    expect((captured[0] as { title: string }).title).toBe('demo');
    expect((captured[0] as { outcome: string }).outcome).toBe('done');
    expect((captured[0] as { steps: unknown[] }).steps).toHaveLength(2);
  });

  it('emits worker/status events for thinking → executing → done sequence', async () => {
    const { sink, worker } = captureSink();
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout']),
      fakeRunner(),
      judgeAlwaysPass(),
      sink,
      { maxAttempts: 1 },
    );
    await ex.startPlan(
      't',
      route([{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }]),
    );
    const forScout = worker
      .filter((e) => e.agentId === 'scout')
      .map((e) => e.status);
    expect(forScout).toContain('thinking');
    expect(forScout).toContain('executing');
    expect(forScout).toContain('done');
  });

  it('emits judge/verdict once per attempt', async () => {
    const { sink, judge } = captureSink();
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout', 'writer']),
      fakeRunner(),
      judgeAlwaysPass(),
      sink,
      { maxAttempts: 1 },
    );
    await ex.startPlan(
      't',
      route([
        { id: 's1', title: 'A', owner: 'scout', dependsOn: [] },
        { id: 's2', title: 'B', owner: 'writer', dependsOn: ['s1'] },
      ]),
    );
    expect(judge).toHaveLength(2);
    for (const e of judge) {
      expect(e.evaluation.verdict).toBe('PASS');
    }
  });
});

describe('PlanExecutor — persona lookup failures', () => {
  it('blocks the step with a clear message when owner has no persona', async () => {
    const { sink } = captureSink();
    const ex = new PlanExecutor(
      { get: () => undefined }, // no persona registered
      fakeRunner(),
      judgeAlwaysPass(),
      sink,
      { maxAttempts: 1 },
    );
    await ex.startPlan(
      't',
      route([{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }]),
    );
    const s = ex.listSteps()[0]!;
    expect(s.status).toBe('blocked');
    expect(s.bubbleText).toMatch(/unknown persona/);
  });
});

describe('PlanExecutor — judge daemon failure', () => {
  it('parks step for human review when judge returns failed', async () => {
    const { sink } = captureSink();
    const judge = {
      async evaluate(_req: JudgeEvaluationRequest): Promise<JudgeEvaluationResponse> {
        return {
          status: 'failed',
          error: {
            code: 'DAEMON_UNAVAILABLE',
            message: 'daemon crashed',
            retryable: true,
          },
        };
      },
    };
    const ex = new PlanExecutor(
      fakePersonaLookup(['scout']),
      fakeRunner(),
      judge,
      sink,
      { maxAttempts: 1 },
    );
    const run = ex.startPlan(
      't',
      route([{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }]),
    );
    // Wait for blocked, then approve.
    for (let i = 0; i < 50; i++) {
      if (ex.listSteps()[0]?.status === 'blocked') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(ex.listSteps()[0]!.status).toBe('blocked');
    ex.resolveReview('s1', 'approved');
    await run;
    expect(ex.listSteps()[0]!.status).toBe('done');
  });
});
