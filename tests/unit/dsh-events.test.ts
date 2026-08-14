import { describe, it, expect } from 'vitest';
import {
  isGameHarnessSessionEvent,
  type GameHarnessSessionEvent,
} from '../../packages/shared/src/dsh-events';

describe('isGameHarnessSessionEvent', () => {
  it('accepts all 5 declared event types', () => {
    const cases: GameHarnessSessionEvent[] = [
      { type: 'route/updated', title: 't', steps: [], emittedAt: 0 },
      {
        type: 'map/projected',
        routeTitle: 't',
        tiles: [],
        edges: [],
        legend: '',
        emittedAt: 0,
      },
      {
        type: 'step/updated',
        step: {
          id: 's1',
          title: 't',
          owner: 'scout',
          dependsOn: [],
          status: 'pending',
          createdAt: 0,
          updatedAt: 0,
          attempt: 0,
        },
        emittedAt: 0,
      },
      {
        type: 'judge/verdict',
        evaluation: {
          id: 'e1',
          agentId: 'scout',
          requestedAt: 0,
          outcome: 'succeeded',
          attempt: 1,
        },
        emittedAt: 0,
      },
      {
        type: 'worker/status',
        agentId: 'scout',
        status: 'thinking',
        emittedAt: 0,
      },
    ];
    for (const c of cases) expect(isGameHarnessSessionEvent(c)).toBe(true);
  });

  it('rejects DSH built-in event names + malformed input', () => {
    // These are DSH built-ins — they legitimately arrive on the event
    // stream but they are NOT ours to project.
    for (const t of [
      'session/message',
      'subagent.started',
      'subagent.finished',
      'agent/inbox/spliced',
      'llm/stream',
    ]) {
      expect(isGameHarnessSessionEvent({ type: t })).toBe(false);
    }
    expect(isGameHarnessSessionEvent(null)).toBe(false);
    expect(isGameHarnessSessionEvent('route/updated')).toBe(false);
    expect(isGameHarnessSessionEvent({})).toBe(false);
    expect(isGameHarnessSessionEvent({ type: 42 })).toBe(false);
  });
});
