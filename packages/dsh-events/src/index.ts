// Custom session-event vocabulary used INTERNALLY between our DSH plugins.
//
// These names are the wire contract inside the DSH runtime: the Planner
// emits `route/updated`, the map-generator plugin emits `map/projected`,
// the Judge external plugin emits `judge/verdict`, and the executor
// emits `step/updated`. The web-transport plugin is the ONLY consumer
// that maps these back onto the web-facing ServerEvent shape.
//
// The web never sees these names — do not expose them through
// ClientCommand / ServerEvent.  The reason we still keep the shapes in
// @game-harness/shared is so every plugin package can `import type`
// them without dragging in the DSH runtime.
//
// Convention: event name uses "/" separator to match DSH's built-in
// session events (session/message, subagent.started, …). Any change
// here bumps the internal "wire version" — every plugin ships a
// compatible pin in its peerDependencies.

import type { AgentId, Evaluation, PlanStep } from '@game-harness/shared';

// ─── route/updated ────────────────────────────────────────────────
// Emitted by the Planner (dsh-plugin-plan-router) once submit_plan (or
// its native equivalent) resolves. Payload is the abstract DAG — no
// coordinates, no tile ids.

export interface RouteStepPayload {
  id: string;
  title: string;
  description?: string;
  owner: AgentId;
  dependsOn: string[];
}

export interface RouteUpdatedEvent {
  type: 'route/updated';
  title: string;
  steps: RouteStepPayload[];
  emittedAt: number;
}

// ─── map/projected ────────────────────────────────────────────────
// Emitted by dsh-plugin-tool-map-generator after the constraint solver
// picks tiles and coordinates. Downstream: web-transport merges this
// with the preceding route/updated into a single plan.updated event.

export interface MapProjectedTile {
  id: string;         // step id
  tile: string;       // TileId from tile catalog
  x: number;
  y: number;
  depth: number;
  phase: 1 | 2 | 3 | 4 | 5;
  ownerMatched: boolean;
}

export interface MapProjectedEdge {
  from: string;
  to: string;
  kind: 'depends' | 'announce';
}

export interface MapProjectedEvent {
  type: 'map/projected';
  routeTitle: string;
  tiles: MapProjectedTile[];
  edges: MapProjectedEdge[];
  legend: string;
  emittedAt: number;
}

// ─── step/updated ─────────────────────────────────────────────────
// Emitted by dsh-plugin-plan-executor whenever a step transitions
// (pending → ready → running → judging → done | blocked). Carries a
// full PlanStep snapshot so consumers don't need to reconstruct.

export interface StepUpdatedEvent {
  type: 'step/updated';
  step: PlanStep;
  emittedAt: number;
}

// ─── judge/verdict ────────────────────────────────────────────────
// Emitted by dsh-plugin-judge-external once the Python daemon returns.
// The full Evaluation is carried inline; the executor decides retry /
// review / continue based on it.

export interface JudgeVerdictEvent {
  type: 'judge/verdict';
  evaluation: Evaluation;
  emittedAt: number;
}

// ─── worker/status ────────────────────────────────────────────────
// Emitted by the executor when a sub-agent's own idle/thinking/executing
// visual state changes — separate from step status so a persona can
// pulse "thinking" between step handoffs without touching PlanStep.

export type WorkerStatus =
  | 'idle'
  | 'thinking'
  | 'executing'
  | 'blocked'
  | 'done';

export interface WorkerStatusEvent {
  type: 'worker/status';
  agentId: AgentId;
  status: WorkerStatus;
  currentStepId?: string;
  emittedAt: number;
}

// Union of every custom event the game-harness plugins emit.
export type GameHarnessSessionEvent =
  | RouteUpdatedEvent
  | MapProjectedEvent
  | StepUpdatedEvent
  | JudgeVerdictEvent
  | WorkerStatusEvent;

// Type-guard for the web-transport plugin. Unknown events pass through
// untouched (they may be DSH built-ins like `session/message`).
const GAME_EVENT_TYPES = new Set<string>([
  'route/updated',
  'map/projected',
  'step/updated',
  'judge/verdict',
  'worker/status',
]);

export function isGameHarnessSessionEvent(x: unknown): x is GameHarnessSessionEvent {
  if (typeof x !== 'object' || x === null) return false;
  const t = (x as { type?: unknown }).type;
  return typeof t === 'string' && GAME_EVENT_TYPES.has(t);
}
