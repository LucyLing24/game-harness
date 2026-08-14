/**
 * Session host plugin — owner of `ctx.gameHarness`.
 *
 * The web-transport plugin (and future clients: CLI, VSCode extension,
 * mobile app) all need to answer the same handful of questions:
 *   • "start a new plan session with this text"
 *   • "continue the current session with this follow-up"
 *   • "append a user turn to a sub-agent's chat log"
 *   • "list past sessions" / "get one session"
 *
 * Rather than each transport plugin reaching into DSH's agent / session
 * / agent-loop services directly, we publish ONE facade — this plugin —
 * and every transport binds to that. This is the seam described in
 * docs/CORDIS-BASICS.md.
 *
 * Real DSH integration is dependency-injected through the `deps` config
 * so the plugin body stays cordis-touching-code only and every branch
 * is unit-testable with fakes.
 *
 * @module @game-harness/dsh-plugin-session-host
 */

import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { AgentId, PlanSession, PlanSessionSummary } from '@game-harness/shared';

// ─── Public contract ─────────────────────────────────────────────

/**
 * The four verbs every session-consuming client asks for.
 * Kept absent of DSH types so the interface can be imported from
 * anywhere (web-transport tests, doc examples, future clients).
 */
export interface GameHarnessService {
  /** Archive the current session and start a fresh plan with `text`. */
  startNewSession(text: string): Promise<void>;
  /** Prompt the live plan agent in the current session. */
  promptCurrent(text: string): Promise<void>;
  /**
   * Append one `user`-role turn to a sub-agent's chat log without
   * triggering another dispatch. The scheduler decides when that agent
   * runs next; this just records the human interjection.
   */
  appendUserTurn(agentId: AgentId, text: string): void;
  /** Every archived session + the current one, oldest → newest. */
  listSessions(): PlanSessionSummary[];
  /** One session's full detail (chats + steps + evaluations), or null. */
  getSession(id: string): PlanSession | null;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    gameHarness: GameHarnessService;
  }
}

// ─── Dependency-injection seam ───────────────────────────────────
// Real DSH mounts wire these to ctx.agentLoop / ctx.session / etc.
// Tests pass in-memory fakes. The plugin body never touches DSH
// services directly — it only reads from `deps`.

export interface SessionHostDeps {
  /** Ask DSH's agent runtime to open a fresh plan session with the given prompt. */
  startPlanSession(text: string): Promise<void>;
  /** Prompt the live plan agent in the current session. */
  promptPlanCurrent(text: string): Promise<void>;
  /** Push a user-role turn into a specific agent's chat log. */
  recordUserTurn(agentId: AgentId, text: string): void;
  /** Return summaries of every persisted session + the live one. */
  listPersistedSessions(): PlanSessionSummary[];
  /** Load one session's detail on demand. */
  loadPersistedSession(id: string): PlanSession | null;
}

// ─── Testable core ────────────────────────────────────────────────
// The service is a thin adapter: it forwards calls to `deps` without
// adding logic. Keeping it as an isolated class lets tests instantiate
// it without cordis and verify the contract.

export function createSessionHost(deps: SessionHostDeps): GameHarnessService {
  return {
    async startNewSession(text: string): Promise<void> {
      await deps.startPlanSession(text);
    },
    async promptCurrent(text: string): Promise<void> {
      await deps.promptPlanCurrent(text);
    },
    appendUserTurn(agentId: AgentId, text: string): void {
      deps.recordUserTurn(agentId, text);
    },
    listSessions(): PlanSessionSummary[] {
      return deps.listPersistedSessions();
    },
    getSession(id: string): PlanSession | null {
      return deps.loadPersistedSession(id);
    },
  };
}

// ─── Config ──────────────────────────────────────────────────────

export interface Config {
  /**
   * Real DSH integration hooks. Omission means the plugin publishes a
   * "no-op fallback" — startNewSession / promptCurrent resolve
   * immediately, listSessions returns an empty array. Useful for tests
   * and for booting the runtime before the real DSH agent runtime is
   * mounted (integration deferred to a later commit).
   */
  deps?: SessionHostDeps;
}

// ─── Plugin body ─────────────────────────────────────────────────

export const name = 'game-harness-session-host';
export const inject: string[] = ['agents'];

export function apply(ctx: Context, config: Config = {}): void {
  const deps = config.deps ?? dshBackedDeps(ctx);
  const service = createSessionHost(deps);
  ctx.reflect.provide('gameHarness', service);

  // Surface swallowed agent errors so an LLM/permission failure inside
  // dsh-agent-loop's kick() catch (which discards its own errors) is
  // still visible to us — otherwise a broken turn just hangs silently.
  const on = (ctx as unknown as { on?: (evt: string, cb: (...args: unknown[]) => void) => () => void }).on;
  if (on) {
    on('agent/error', (...args) => {
      const errArg = args.find((a): a is { error?: Error } => typeof a === 'object' && a !== null && 'error' in a);
      const err = errArg?.error;
      // eslint-disable-next-line no-console
      console.warn('[session-host] agent/error:', err instanceof Error ? err.message : String(err));
    });
  }
}

apply.inject = inject;
export default apply;

// ─── DSH-backed deps ─────────────────────────────────────────────
// Reaches into ctx.agents to find the planner agent created by
// dsh-agent-loop from cordis.yml, and forwards user text to it via
// agent.followup(). If the planner isn't ready yet (agent-loop hasn't
// finished startup, or config lacks a planner entry), calls warn and
// return — same graceful-degrade contract as the no-op fallback.

interface AgentHandle {
  id: string;
  followup(msg: unknown): void;
}
interface AgentsService {
  list(): AgentHandle[];
  get(id: string): AgentHandle | undefined;
}

function dshBackedDeps(ctx: Context): SessionHostDeps {
  const agentsSvc = () =>
    (ctx as unknown as { agents?: AgentsService }).agents;

  const findPlanner = (): AgentHandle | undefined => {
    const svc = agentsSvc();
    if (!svc) return undefined;
    // agent-loop creates planner with sessionId `planner-session-<uuid>`;
    // also support the case where a caller pinned sessionId to `planner`.
    return svc.list().find((a) => a.id === 'planner' || a.id.startsWith('planner-session-'));
  };

  const promptPlanner = async (text: string, verb: string): Promise<void> => {
    const planner = findPlanner();
    if (!planner) {
      // eslint-disable-next-line no-console
      console.warn(`[session-host] ${verb}: planner agent not registered yet`);
      return;
    }
    planner.followup(
      createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }),
    );
  };

  return {
    async startPlanSession(text) {
      await promptPlanner(text, 'startPlanSession');
    },
    async promptPlanCurrent(text) {
      await promptPlanner(text, 'promptPlanCurrent');
    },
    recordUserTurn(agentId, text) {
      const svc = agentsSvc();
      if (!svc) return;
      const target = svc.list().find((a) => a.id === agentId || a.id.startsWith(`${agentId}-session-`));
      if (!target) {
        // eslint-disable-next-line no-console
        console.warn(`[session-host] recordUserTurn: no agent for id "${agentId}"`);
        return;
      }
      // No dispatch — just annotate the transcript. dsh-agent-loop's
      // Agent.followup dispatches; there is no supported "append without
      // dispatch" primitive in dsh-agent-loop v0.1.0-rc.6, so this stays
      // a warn-only path until we add one.
      // eslint-disable-next-line no-console
      console.warn('[session-host] recordUserTurn is not yet implemented in the dsh-agent-loop API');
    },
    listPersistedSessions() {
      return [];
    },
    loadPersistedSession() {
      return null;
    },
  };
}
