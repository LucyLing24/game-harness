import { describe, it, expect } from 'vitest';
import { translate } from '../src/translator';

describe('translate', () => {
  it('plan.send → start-session', () => {
    expect(translate({ type: 'plan.send', text: 'do X' })).toEqual({
      action: 'start-session',
      text: 'do X',
    });
  });

  it('agent.reply to plan → continue-plan (not start-session — that would wipe chat)', () => {
    expect(
      translate({ type: 'agent.reply', agentId: 'plan', text: 'also add Y' }),
    ).toEqual({ action: 'continue-plan', text: 'also add Y' });
  });

  it('agent.reply to sub-agent → append-agent-user (no dispatch)', () => {
    expect(
      translate({ type: 'agent.reply', agentId: 'scout', text: 'try harder' }),
    ).toEqual({ action: 'append-agent-user', agentId: 'scout', text: 'try harder' });
  });

  it('step.review.decide → resolve-review with both decisions', () => {
    expect(
      translate({ type: 'step.review.decide', stepId: 's1', decision: 'approved' }),
    ).toEqual({ action: 'resolve-review', stepId: 's1', decision: 'approved' });
    expect(
      translate({ type: 'step.review.decide', stepId: 's1', decision: 'rejected' }),
    ).toEqual({ action: 'resolve-review', stepId: 's1', decision: 'rejected' });
  });

  it('session.history → send-history', () => {
    expect(translate({ type: 'session.history', agentId: 'writer' })).toEqual({
      action: 'send-history',
      agentId: 'writer',
    });
  });

  it('sessions.list → list-sessions', () => {
    expect(translate({ type: 'sessions.list' })).toEqual({
      action: 'list-sessions',
    });
  });

  it('session.get → get-session with id', () => {
    expect(translate({ type: 'session.get', id: 'sess-42' })).toEqual({
      action: 'get-session',
      id: 'sess-42',
    });
  });
});
