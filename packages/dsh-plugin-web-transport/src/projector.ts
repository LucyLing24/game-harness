/**
 * Projector.
 *
 * DSH speaks a session-log vocabulary; our React UI speaks a
 * product-shaped `ServerEvent` vocabulary. The projector is a stateful
 * pure class (no DSH imports, no cordis imports) that takes incoming
 * DSH-side events and returns 0..N `ServerEvent`s the web has always
 * consumed.
 *
 * The old bridge did most of this inline in scheduler + gateway +
 * store; consolidating into one place lets us unit-test the mapping
 * without booting cordis, and lets the plugin body stay ~150 lines of
 * wiring.
 *
 * Notable design decisions:
 *   • Route + map are TWO DSH events but ONE web event (`plan.updated`).
 *     We buffer the route until the map arrives (matching by title)
 *     and then combine into a single PlanStep array.
 *   • Assistant / user / system content blocks are flattened to plain
 *     text for `chat.message` — the ChatPanel's MarkdownBody handles
 *     the rest. Tool-call / tool-result blocks are surfaced as system
 *     messages so power users can see what happened without leaving
 *     the chat.
 *   • WorldState "snapshot" is derived on demand from the projector's
 *     internal caches — the projector is the single source of truth for
 *     what web should show.
 */

import type {
  AgentId,
  AgentSprite,
  ChatTurn,
  Evaluation,
  JudgeVerdictEvent,
  MapProjectedEvent,
  PlanSessionSummary,
  PlanStep,
  RouteStepPayload,
  RouteUpdatedEvent,
  ServerEvent,
  Station,
  StepUpdatedEvent,
  SystemDimension,
  SystemState,
  Task,
  TileId,
  Toast,
  WorkerStatus,
  WorkerStatusEvent,
  WorldState,
} from '@game-harness/shared';

// ─── DSH-side inbound event shapes (kept structural so we don't need
//     to import DSH types at the projector level) ────────────────

export interface DshMessageEvent {
  type: 'session/message';
  agentId: AgentId;
  sessionId: string;
  role: 'user' | 'assistant' | 'system';
  /**
   * Plain-text projection of the message's ContentBlock[] — the DSH
   * plugin body flattens the block union before handing it here so
   * the projector doesn't need to know about ContentBlock types.
   */
  text: string;
  at: number;
}

export interface DshSubagentEvent {
  type: 'subagent.started' | 'subagent.finished';
  agentId: AgentId;
  /** The step this run belongs to, if the executor labelled it. */
  stepId?: string;
}

export type InboundEvent =
  | DshMessageEvent
  | DshSubagentEvent
  | RouteUpdatedEvent
  | MapProjectedEvent
  | StepUpdatedEvent
  | JudgeVerdictEvent
  | WorkerStatusEvent
  | { type: 'session.reset'; sessionId: string; startedAt: number }
  | { type: 'sessions.list'; sessions: PlanSessionSummary[] }
  | { type: 'system.status'; status: {
      dimension: SystemDimension;
      state: SystemState;
      detail?: string;
      updatedAt: number;
    }; }
  | { type: 'toast'; toast: Toast };

// ─── Projector ────────────────────────────────────────────────────

const DEFAULT_STATIONS: Station[] = [
  { id: 'plan', label: 'PLAN', x: 0, y: 0 },
];

export class Projector {
  // Composition buffers: a route event is meaningless without its map;
  // we hold onto the last route until the matching map arrives.
  private pendingRoute: RouteUpdatedEvent | null = null;
  private lastRoute: RouteUpdatedEvent | null = null;
  private lastMap: MapProjectedEvent | null = null;

  // Projection state — mirrors what web's WorldStore holds.
  private agents = new Map<AgentId, AgentSprite>();
  private stations = new Map<string, Station>();
  private chats = new Map<AgentId, ChatTurn[]>();
  private steps = new Map<string, PlanStep>();
  private evaluations = new Map<string, Evaluation>();
  private planTitle = '';
  private sessions: PlanSessionSummary[] = [];

  constructor() {
    // Seed the plan station + agent so the UI has something to render
    // before the first plan lands.
    for (const s of DEFAULT_STATIONS) this.stations.set(s.id, s);
    this.agents.set('plan', { id: 'plan', station: 'plan', status: 'idle' });
  }

  /**
   * Project one inbound event to zero or more ServerEvent frames the
   * WS layer can send. Order is preserved; consumers should broadcast
   * in the returned order.
   */
  project(event: InboundEvent): ServerEvent[] {
    switch (event.type) {
      case 'session/message':
        return this.projectMessage(event);
      case 'subagent.started':
        return this.projectSubagentTransition(event.agentId, 'thinking');
      case 'subagent.finished':
        return this.projectSubagentTransition(event.agentId, 'idle');
      case 'route/updated':
        return this.projectRoute(event);
      case 'map/projected':
        return this.projectMap(event);
      case 'step/updated':
        return this.projectStep(event);
      case 'judge/verdict':
        return this.projectVerdict(event);
      case 'worker/status':
        return this.projectWorkerStatus(event);
      case 'session.reset':
        return this.projectSessionReset(event);
      case 'sessions.list':
        this.sessions = event.sessions;
        return [{ type: 'sessions.list', sessions: event.sessions }];
      case 'system.status':
        return [{ type: 'system.status', status: event.status }];
      case 'toast':
        return [{ type: 'toast', toast: event.toast }];
    }
  }

  /** Full snapshot for a freshly-connected client. */
  snapshot(): ServerEvent {
    const state: WorldState = {
      agents: [...this.agents.values()],
      stations: [...this.stations.values()],
      edges: this.edgesFromRoute(),
      tasks: [],
      chats: Object.fromEntries(this.chats.entries()),
      evaluations: [...this.evaluations.values()].sort(
        (a, b) => a.requestedAt - b.requestedAt,
      ),
      steps: [...this.steps.values()].sort((a, b) => a.createdAt - b.createdAt),
      planTitle: this.planTitle,
    };
    return { type: 'snapshot', state };
  }

  /** Cached sessions list (for `sessions.list` command replies). */
  listSessions(): PlanSessionSummary[] {
    return this.sessions;
  }

  /** Cached chat log for an agent (for `session.history` command). */
  chatFor(agentId: AgentId): ChatTurn[] {
    return this.chats.get(agentId) ?? [];
  }

  // ─── Individual projections ─────────────────────────────────────

  private projectMessage(e: DshMessageEvent): ServerEvent[] {
    const turn: ChatTurn = { role: e.role, text: e.text, at: e.at };
    const arr = this.chats.get(e.agentId) ?? [];
    arr.push(turn);
    this.chats.set(e.agentId, arr);
    return [
      {
        type: 'chat.message',
        agentId: e.agentId,
        sessionId: e.sessionId,
        role: e.role,
        text: e.text,
        at: e.at,
      },
    ];
  }

  private projectSubagentTransition(
    agentId: AgentId,
    status: WorkerStatus,
  ): ServerEvent[] {
    // Merge into existing agent record. If the agent hasn't been seen
    // yet, register a station for it so the map has a hex.
    if (!this.stations.has(agentId)) {
      this.stations.set(agentId, {
        id: agentId,
        label: agentId.toUpperCase(),
        x: 0,
        y: 0,
      });
    }
    const next: AgentSprite = {
      id: agentId,
      station: agentId,
      status,
    };
    this.agents.set(agentId, next);
    return [{ type: 'agent.changed', agent: next }];
  }

  private projectRoute(e: RouteUpdatedEvent): ServerEvent[] {
    // If a map already arrived first (unusual, but possible on WS
    // reconnect where both events sit in a snapshot), emit combined
    // plan.updated immediately.
    this.pendingRoute = e;
    if (this.lastMap && this.lastMap.routeTitle === e.title) {
      return this.emitCombinedPlan(e, this.lastMap);
    }
    return [];
  }

  private projectMap(e: MapProjectedEvent): ServerEvent[] {
    this.lastMap = e;
    if (this.pendingRoute && this.pendingRoute.title === e.routeTitle) {
      const events = this.emitCombinedPlan(this.pendingRoute, e);
      this.pendingRoute = null;
      return events;
    }
    // Map came without matching route — buffer and wait.
    return [];
  }

  private emitCombinedPlan(
    route: RouteUpdatedEvent,
    map: MapProjectedEvent,
  ): ServerEvent[] {
    const now = route.emittedAt;
    // Index map tiles by step id for O(1) lookup.
    const tileById = new Map(map.tiles.map((t) => [t.id, t]));
    // Rebuild the plan step catalogue from the route + map. Any status
    // patches that arrive later (via step/updated) update this map.
    this.steps.clear();
    for (const s of route.steps) {
      const tile = tileById.get(s.id);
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
        tile: tile?.tile as TileId | undefined,
      };
      this.steps.set(step.id, step);
    }
    // Every owner appearing in the route gets a station so their
    // sprite renders on the map.
    for (const s of route.steps) {
      if (!this.stations.has(s.owner)) {
        this.stations.set(s.owner, {
          id: s.owner,
          label: s.owner.toUpperCase(),
          x: 0,
          y: 0,
        });
      }
      if (!this.agents.has(s.owner)) {
        this.agents.set(s.owner, {
          id: s.owner,
          station: s.owner,
          status: 'idle',
        });
      }
    }
    this.planTitle = route.title;
    this.lastRoute = route;
    return [
      {
        type: 'plan.updated',
        title: route.title,
        steps: [...this.steps.values()],
      },
    ];
  }

  private projectStep(e: StepUpdatedEvent): ServerEvent[] {
    // Preserve the tile assignment from the initial combined plan so a
    // later status-only patch doesn't lose x/y/tile.
    const prior = this.steps.get(e.step.id);
    const merged: PlanStep = {
      ...prior,
      ...e.step,
      tile: e.step.tile ?? prior?.tile,
    };
    this.steps.set(e.step.id, merged);
    return [{ type: 'step.updated', step: merged }];
  }

  private projectVerdict(e: JudgeVerdictEvent): ServerEvent[] {
    this.evaluations.set(e.evaluation.id, e.evaluation);
    return [{ type: 'evaluation.updated', evaluation: e.evaluation }];
  }

  private projectWorkerStatus(e: WorkerStatusEvent): ServerEvent[] {
    if (!this.stations.has(e.agentId)) {
      this.stations.set(e.agentId, {
        id: e.agentId,
        label: e.agentId.toUpperCase(),
        x: 0,
        y: 0,
      });
    }
    const next: AgentSprite = {
      id: e.agentId,
      station: e.agentId,
      status: e.status,
      currentTaskId: e.currentStepId,
    };
    this.agents.set(e.agentId, next);
    return [{ type: 'agent.changed', agent: next }];
  }

  private projectSessionReset(e: {
    type: 'session.reset';
    sessionId: string;
    startedAt: number;
  }): ServerEvent[] {
    // Wipe cached UI state so a fresh plan.send doesn't leak previous
    // agent chatter into the new session's UI.
    this.chats.clear();
    this.steps.clear();
    this.evaluations.clear();
    this.planTitle = '';
    this.pendingRoute = null;
    this.lastRoute = null;
    this.lastMap = null;
    // Reset sub-agent workers to idle; plan stays.
    for (const [id, a] of this.agents) {
      if (id === 'plan') continue;
      this.agents.set(id, { ...a, status: 'idle' });
    }
    return [
      { type: 'session.reset', sessionId: e.sessionId, startedAt: e.startedAt },
    ];
  }

  private edgesFromRoute() {
    // The web renders DAG edges from PlanStep.dependsOn directly, so
    // the wire-level `edges` field can stay empty. Kept for schema
    // parity with the pre-DSH WorldState shape.
    return [];
  }
}
