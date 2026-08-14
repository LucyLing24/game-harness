import { describe, it, expect } from 'vitest';
import { Projector, type InboundEvent } from '../src/projector';
import type { PlanStep } from '@game-harness/shared';

const now = 1_000_000;

describe('Projector — session/message', () => {
  it('projects one chat turn per DSH message event', () => {
    const p = new Projector();
    const out = p.project({
      type: 'session/message',
      agentId: 'plan',
      sessionId: 'sess-1',
      role: 'agent',
      text: 'Plan submitted — 3 steps.',
      at: now,
    });
    expect(out).toEqual([
      {
        type: 'chat.message',
        agentId: 'plan',
        sessionId: 'sess-1',
        role: 'agent',
        text: 'Plan submitted — 3 steps.',
        at: now,
      },
    ]);
  });

  it('caches chat turns per agent for later chatFor()', () => {
    const p = new Projector();
    p.project({
      type: 'session/message',
      agentId: 'scout',
      sessionId: 'sess-1',
      role: 'user',
      text: 'find 3 papers',
      at: now,
    });
    p.project({
      type: 'session/message',
      agentId: 'scout',
      sessionId: 'sess-1',
      role: 'agent',
      text: 'found 3',
      at: now + 1,
    });
    p.project({
      type: 'session/message',
      agentId: 'writer',
      sessionId: 'sess-1',
      role: 'agent',
      text: 'drafted intro',
      at: now + 2,
    });
    expect(p.chatFor('scout').map((t) => t.text)).toEqual(['find 3 papers', 'found 3']);
    expect(p.chatFor('writer').map((t) => t.text)).toEqual(['drafted intro']);
    expect(p.chatFor('unknown')).toEqual([]);
  });
});

describe('Projector — subagent transitions', () => {
  it('subagent.started flips agent status to thinking + registers a station', () => {
    const p = new Projector();
    const out = p.project({ type: 'subagent.started', agentId: 'scout' });
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      type: 'agent.changed',
      agent: { id: 'scout', station: 'scout', status: 'thinking' },
    });
    // Station recorded for the snapshot.
    const snap = p.snapshot();
    expect(snap.type).toBe('snapshot');
    if (snap.type === 'snapshot') {
      expect(snap.state.stations.some((s) => s.id === 'scout')).toBe(true);
    }
  });

  it('subagent.finished flips agent status back to idle', () => {
    const p = new Projector();
    p.project({ type: 'subagent.started', agentId: 'scout' });
    const out = p.project({ type: 'subagent.finished', agentId: 'scout' });
    expect(out[0]).toEqual({
      type: 'agent.changed',
      agent: { id: 'scout', station: 'scout', status: 'idle' },
    });
  });
});

describe('Projector — route + map composition', () => {
  const routeEvent = (): InboundEvent => ({
    type: 'route/updated',
    title: 'demo',
    steps: [
      { id: 's1', title: 'Find', owner: 'scout', dependsOn: [] },
      { id: 's2', title: 'Draft', owner: 'writer', dependsOn: ['s1'] },
    ],
    emittedAt: now,
  });
  const mapEvent = (): InboundEvent => ({
    type: 'map/projected',
    routeTitle: 'demo',
    tiles: [
      { id: 's1', tile: 'LIA5', x: 0, y: 0, depth: 0, phase: 1, ownerMatched: true },
      { id: 's2', tile: 'L4D1', x: 0, y: 120, depth: 1, phase: 4, ownerMatched: true },
    ],
    edges: [{ from: 's1', to: 's2', kind: 'depends' }],
    legend: 'demo · 2 steps · Phase 1 → 4',
    emittedAt: now + 1,
  });

  it('holds route silently until map arrives, then combines into plan.updated', () => {
    const p = new Projector();
    const afterRoute = p.project(routeEvent());
    expect(afterRoute).toEqual([]); // no plan.updated yet
    const afterMap = p.project(mapEvent());
    expect(afterMap).toHaveLength(1);
    expect(afterMap[0]!.type).toBe('plan.updated');
    if (afterMap[0]!.type === 'plan.updated') {
      expect(afterMap[0]!.title).toBe('demo');
      expect(afterMap[0]!.steps).toHaveLength(2);
      const s1 = afterMap[0]!.steps.find((s) => s.id === 's1') as PlanStep;
      expect(s1.tile).toBe('LIA5');
      expect(s1.owner).toBe('scout');
      expect(s1.status).toBe('pending');
      const s2 = afterMap[0]!.steps.find((s) => s.id === 's2') as PlanStep;
      expect(s2.dependsOn).toEqual(['s1']);
      expect(s2.tile).toBe('L4D1');
    }
  });

  it('handles map-first order too (WS reconnect can deliver events reordered)', () => {
    const p = new Projector();
    p.project(mapEvent()); // no plan.updated yet
    const after = p.project(routeEvent());
    expect(after).toHaveLength(1);
    expect(after[0]!.type).toBe('plan.updated');
  });

  it('ignores mismatched title (route "A" + map for "B") — no plan.updated', () => {
    const p = new Projector();
    p.project({ ...routeEvent(), title: 'A' } as InboundEvent);
    const out = p.project({ ...mapEvent(), routeTitle: 'B' } as InboundEvent);
    expect(out).toEqual([]);
  });

  it('registers a station + idle agent for every owner in the route', () => {
    const p = new Projector();
    p.project(routeEvent());
    p.project(mapEvent());
    const snap = p.snapshot();
    if (snap.type !== 'snapshot') throw new Error('expected snapshot');
    const stationIds = snap.state.stations.map((s) => s.id).sort();
    expect(stationIds).toContain('scout');
    expect(stationIds).toContain('writer');
    expect(snap.state.agents.some((a) => a.id === 'scout' && a.status === 'idle')).toBe(true);
  });

  it('subsequent route/map with new title REPLACES the plan', () => {
    const p = new Projector();
    p.project(routeEvent());
    p.project(mapEvent());
    p.project({
      ...routeEvent(),
      title: 'v2',
      steps: [{ id: 't1', title: 'Only', owner: 'coder', dependsOn: [] }],
    } as InboundEvent);
    p.project({
      ...mapEvent(),
      routeTitle: 'v2',
      tiles: [
        { id: 't1', tile: 'LIA4', x: 0, y: 0, depth: 0, phase: 1, ownerMatched: true },
      ],
      edges: [],
      legend: 'v2 · 1 step · Phase 1',
    } as InboundEvent);
    const snap = p.snapshot();
    if (snap.type !== 'snapshot') throw new Error('expected snapshot');
    expect(snap.state.planTitle).toBe('v2');
    expect(snap.state.steps).toHaveLength(1);
    expect(snap.state.steps[0]!.id).toBe('t1');
  });
});

describe('Projector — step/updated preserves tile + coords across status patches', () => {
  it('step.updated after plan.updated keeps tile from the map projection', () => {
    const p = new Projector();
    p.project({
      type: 'route/updated',
      title: 't',
      steps: [{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }],
      emittedAt: now,
    });
    p.project({
      type: 'map/projected',
      routeTitle: 't',
      tiles: [{ id: 's1', tile: 'LIA5', x: 0, y: 0, depth: 0, phase: 1, ownerMatched: true }],
      edges: [],
      legend: 't · 1 step · Phase 1',
      emittedAt: now + 1,
    });
    const out = p.project({
      type: 'step/updated',
      step: {
        id: 's1',
        title: 'A',
        owner: 'scout',
        dependsOn: [],
        status: 'running',
        createdAt: now,
        updatedAt: now + 100,
        attempt: 1,
        bubbleText: 'working on A',
      },
      emittedAt: now + 100,
    });
    expect(out).toHaveLength(1);
    if (out[0]!.type === 'step.updated') {
      expect(out[0]!.step.tile).toBe('LIA5');
      expect(out[0]!.step.status).toBe('running');
      expect(out[0]!.step.bubbleText).toBe('working on A');
    }
  });
});

describe('Projector — verdict → evaluation.updated', () => {
  it('caches evaluation for snapshot + emits evaluation.updated', () => {
    const p = new Projector();
    const evaluation = {
      id: 'ev-1',
      agentId: 'scout' as const,
      taskId: 's1',
      taskTitle: 'Find',
      requestedAt: now,
      completedAt: now + 100,
      outcome: 'succeeded' as const,
      verdict: 'PASS' as const,
      nextAction: 'CONTINUE' as const,
      confidence: 0.9,
      attempt: 1,
    };
    const out = p.project({
      type: 'judge/verdict',
      evaluation,
      emittedAt: now + 100,
    });
    expect(out).toEqual([{ type: 'evaluation.updated', evaluation }]);
    const snap = p.snapshot();
    if (snap.type !== 'snapshot') throw new Error('expected snapshot');
    expect(snap.state.evaluations).toHaveLength(1);
  });
});

describe('Projector — worker/status', () => {
  it('emits agent.changed with the requested status', () => {
    const p = new Projector();
    const out = p.project({
      type: 'worker/status',
      agentId: 'scout',
      status: 'thinking',
      currentStepId: 's1',
      emittedAt: now,
    });
    if (out[0]!.type === 'agent.changed') {
      expect(out[0]!.agent.id).toBe('scout');
      expect(out[0]!.agent.status).toBe('thinking');
      expect(out[0]!.agent.currentTaskId).toBe('s1');
    }
  });
});

describe('Projector — session.reset wipes cached state but keeps plan sprite', () => {
  it('clears chats/steps/evaluations, keeps plan agent idle', () => {
    const p = new Projector();
    p.project({
      type: 'session/message',
      agentId: 'scout',
      sessionId: 's',
      role: 'agent',
      text: 'x',
      at: now,
    });
    p.project({
      type: 'route/updated',
      title: 't',
      steps: [{ id: 's1', title: 'A', owner: 'scout', dependsOn: [] }],
      emittedAt: now,
    });
    p.project({
      type: 'map/projected',
      routeTitle: 't',
      tiles: [{ id: 's1', tile: 'LIA5', x: 0, y: 0, depth: 0, phase: 1, ownerMatched: true }],
      edges: [],
      legend: '',
      emittedAt: now,
    });
    p.project({ type: 'subagent.started', agentId: 'scout' });
    const out = p.project({
      type: 'session.reset',
      sessionId: 'sess-2',
      startedAt: now + 1000,
    });
    expect(out).toEqual([
      { type: 'session.reset', sessionId: 'sess-2', startedAt: now + 1000 },
    ]);
    const snap = p.snapshot();
    if (snap.type !== 'snapshot') throw new Error('expected snapshot');
    expect(snap.state.steps).toEqual([]);
    expect(snap.state.chats).toEqual({});
    expect(snap.state.evaluations).toEqual([]);
    expect(snap.state.planTitle).toBe('');
    // Plan sprite persists.
    expect(snap.state.agents.some((a) => a.id === 'plan')).toBe(true);
    // Sub-agent sprites reset to idle (were thinking).
    const scout = snap.state.agents.find((a) => a.id === 'scout');
    expect(scout?.status).toBe('idle');
  });
});

describe('Projector — snapshot()', () => {
  it('fresh projector snapshots with only the plan station + idle plan agent', () => {
    const p = new Projector();
    const snap = p.snapshot();
    if (snap.type !== 'snapshot') throw new Error('expected snapshot');
    expect(snap.state.agents).toEqual([
      { id: 'plan', station: 'plan', status: 'idle' },
    ]);
    expect(snap.state.stations.map((s) => s.id)).toEqual(['plan']);
    expect(snap.state.steps).toEqual([]);
    expect(snap.state.chats).toEqual({});
    expect(snap.state.planTitle).toBe('');
  });

  it('re-derives snapshot state from cached projections', () => {
    const p = new Projector();
    p.project({
      type: 'route/updated',
      title: 'x',
      steps: [
        { id: 's1', title: 'A', owner: 'scout', dependsOn: [] },
        { id: 's2', title: 'B', owner: 'writer', dependsOn: ['s1'] },
      ],
      emittedAt: now,
    });
    p.project({
      type: 'map/projected',
      routeTitle: 'x',
      tiles: [
        { id: 's1', tile: 'LIA5', x: 0, y: 0, depth: 0, phase: 1, ownerMatched: true },
        { id: 's2', tile: 'L4D1', x: 0, y: 120, depth: 1, phase: 4, ownerMatched: true },
      ],
      edges: [],
      legend: '',
      emittedAt: now,
    });
    const snap = p.snapshot();
    if (snap.type !== 'snapshot') throw new Error('expected snapshot');
    expect(snap.state.planTitle).toBe('x');
    expect(snap.state.steps.map((s) => s.id)).toEqual(['s1', 's2']);
  });
});

describe('Projector — passthroughs (sessions.list / system.status / toast)', () => {
  it('sessions.list is buffered so listSessions() returns the latest', () => {
    const p = new Projector();
    const sessions = [
      { id: 's1', title: 'old', startedAt: 1, endedAt: 2 },
      { id: 's2', title: 'now', startedAt: 3, endedAt: null },
    ];
    const out = p.project({ type: 'sessions.list', sessions });
    expect(out).toEqual([{ type: 'sessions.list', sessions }]);
    expect(p.listSessions()).toEqual(sessions);
  });

  it('system.status passes through untouched', () => {
    const p = new Projector();
    const status = {
      dimension: 'dsh' as const,
      state: 'degraded' as const,
      detail: 'high latency',
      updatedAt: now,
    };
    const out = p.project({ type: 'system.status', status });
    expect(out).toEqual([{ type: 'system.status', status }]);
  });

  it('toast passes through untouched', () => {
    const p = new Projector();
    const toast = {
      id: 't-1',
      level: 'warn' as const,
      title: 'plan retry',
      at: now,
      ttlMs: 3000,
    };
    const out = p.project({ type: 'toast', toast });
    expect(out).toEqual([{ type: 'toast', toast }]);
  });
});
