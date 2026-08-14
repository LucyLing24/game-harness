/**
 * Command translator.
 *
 * Converts wire `ClientCommand` frames (from the web) into an intent
 * object the cordis plugin body can dispatch to real DSH services.
 * Kept as a pure function so `translate()` is trivially testable —
 * the plugin apply() just switches on the returned `action` field.
 *
 * The mapping:
 *   plan.send            → start-session (fresh plan)
 *   agent.reply (plan)   → continue-plan-session (append + prompt again)
 *   agent.reply (other)  → append-agent-user (chat log only; the executor
 *                          decides when to re-dispatch that agent)
 *   step.review.decide   → resolve-review
 *   session.history      → send-history
 *   sessions.list        → list-sessions
 *   session.get          → get-session
 */

import type { AgentId, ClientCommand, ReviewDecision } from '@game-harness/shared';

export type TranslatedAction =
  | { action: 'start-session'; text: string }
  | { action: 'continue-plan'; text: string }
  | { action: 'append-agent-user'; agentId: AgentId; text: string }
  | { action: 'resolve-review'; stepId: string; decision: ReviewDecision }
  | { action: 'send-history'; agentId: AgentId }
  | { action: 'list-sessions' }
  | { action: 'get-session'; id: string }
  | { action: 'noop' };

export function translate(cmd: ClientCommand): TranslatedAction {
  switch (cmd.type) {
    case 'plan.send':
      return { action: 'start-session', text: cmd.text };
    case 'agent.reply':
      if (cmd.agentId === 'plan') {
        return { action: 'continue-plan', text: cmd.text };
      }
      return { action: 'append-agent-user', agentId: cmd.agentId, text: cmd.text };
    case 'step.review.decide':
      return {
        action: 'resolve-review',
        stepId: cmd.stepId,
        decision: cmd.decision as ReviewDecision,
      };
    case 'session.history':
      return { action: 'send-history', agentId: cmd.agentId };
    case 'sessions.list':
      return { action: 'list-sessions' };
    case 'session.get':
      return { action: 'get-session', id: cmd.id };
    default:
      // Exhaustiveness guard — TS should have caught it; if a runtime
      // frame slips through the type guard we noop instead of throwing.
      return { action: 'noop' };
  }
}
