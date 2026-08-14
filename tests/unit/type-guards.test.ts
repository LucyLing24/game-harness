import { describe, expect, it } from 'vitest';
import {
  isClientCommand,
  isServerEvent,
} from '../../packages/shared/src/index';

describe('shared type guards', () => {
  describe('isServerEvent', () => {
    it('accepts every declared event type', () => {
      const cases: unknown[] = [
        { type: 'snapshot', state: {} },
        { type: 'agent.changed', agent: {} },
        { type: 'chat.message', agentId: 'plan', sessionId: 'main', role: 'agent', text: 'hi', at: 0 },
        { type: 'evaluation.updated', evaluation: {} },
        { type: 'plan.updated', title: 't', steps: [] },
        { type: 'step.updated', step: {} },
        { type: 'session.reset', sessionId: 's', startedAt: 0 },
        { type: 'sessions.list', sessions: [] },
        { type: 'session.detail', session: {} },
        { type: 'system.status', status: { dimension: 'dsh', state: 'ok', updatedAt: 0 } },
        { type: 'toast', toast: { id: 'x', level: 'info', title: 'hi', at: 0 } },
      ];
      for (const c of cases) expect(isServerEvent(c)).toBe(true);
    });

    it('rejects unknown or malformed shapes (including retired edge/task events)', () => {
      // These three were shipped by the OpenClaw-era bridge and have
      // no emitter in the DSH runtime — the type guard must not admit
      // them any more.
      expect(isServerEvent({ type: 'edge.added', edge: {} })).toBe(false);
      expect(isServerEvent({ type: 'edge.removed', edgeId: 'e1' })).toBe(false);
      expect(isServerEvent({ type: 'task.updated', task: {} })).toBe(false);
      expect(isServerEvent(null)).toBe(false);
      expect(isServerEvent(undefined)).toBe(false);
      expect(isServerEvent('snapshot')).toBe(false);
      expect(isServerEvent({})).toBe(false);
      expect(isServerEvent({ type: 42 })).toBe(false);
      expect(isServerEvent({ type: 'evil.injection' })).toBe(false);
    });
  });

  describe('isClientCommand', () => {
    it('accepts the 6 declared commands', () => {
      const cases: unknown[] = [
        { type: 'plan.send', text: 'x' },
        { type: 'session.history', agentId: 'plan' },
        { type: 'step.review.decide', stepId: 's1', decision: 'approved' },
        { type: 'agent.reply', agentId: 'plan', text: 'x' },
        { type: 'sessions.list' },
        { type: 'session.get', id: 's' },
      ];
      for (const c of cases) expect(isClientCommand(c)).toBe(true);
    });

    it('rejects unknown types (including legacy agent.spawn)', () => {
      expect(isClientCommand({ type: 'plan.hack' })).toBe(false);
      expect(isClientCommand({ type: 'agent.spawn', agentId: 'plan', task: 't' })).toBe(false);
      expect(isClientCommand([])).toBe(false);
    });
  });
});
