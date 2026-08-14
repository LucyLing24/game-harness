// Shared protocol between bridge <-> web. Keep this dependency-free.

export type AgentId = string;

export type AgentStatus =
  | 'idle'
  | 'thinking'
  | 'executing'
  | 'blocked'
  | 'done';

export interface Station {
  id: AgentId;
  label: string;
  x: number;
  y: number;
}

export interface AgentSprite {
  id: AgentId;
  station: AgentId;
  status: AgentStatus;
  currentTaskId?: string;
}

export type EdgeKind = 'spawn' | 'announce';

export interface Edge {
  id: string;
  kind: EdgeKind;
  from: AgentId;
  to: AgentId;
  taskId?: string;
  at: number;
}

export type TaskStatus = 'pending' | 'running' | 'done' | 'blocked';

export interface Task {
  id: string;
  owner: AgentId;
  title: string;
  status: TaskStatus;
  dependsOn?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface WorldState {
  agents: AgentSprite[];
  stations: Station[];
  edges: Edge[];
  tasks: Task[];
  // Optional so older bridge snapshots still parse; new clients use this
  // to restore chat history after a WebSocket reconnect.
  chats?: Record<AgentId, ChatTurn[]>;
  evaluations?: Evaluation[];
  // The full plan submitted by the plan agent. Empty until the user
  // sends their first request and plan calls submit_plan.
  steps?: PlanStep[];
  planTitle?: string;
}

// ─── Plan graph ────────────────────────────────────────────────────
// The plan agent's structured output. Each step becomes a hex on the
// map; steps with dependsOn wait for their parents to finish before
// running; each step is executed by exactly one sub-agent.

export type StepStatus =
  | 'pending'      // waiting on deps
  | 'ready'        // deps satisfied, queued
  | 'running'      // sub-agent working on it
  | 'judging'      // sub-agent finished; Judge is evaluating
  | 'blocked'      // Judge asked for human review, or hard failure
  | 'done';        // Judge PASSed (or user approved)

// Hex tile art. Plan agent picks one per step so the tile visually
// matches the step's narrative phase (setup → dig → process → decode
// → deliver) and owner. See packages/agents/plan/SOUL.md for the catalog.
export type TileId =
  | 'LIA1' | 'LIA2' | 'LIA3' | 'LIA4' | 'LIA5' | 'LIA6'
  | 'L2B1' | 'L2B2' | 'L2B3' | 'L2B4'
  | 'L3C1' | 'L3C2' | 'L3C3'
  | 'L4D1' | 'L4D2' | 'L4D3'
  | 'L5E1' | 'L5E2' | 'L5E3' | 'L5E4' | 'L5E5';

export const ALL_TILE_IDS: TileId[] = [
  'LIA1', 'LIA2', 'LIA3', 'LIA4', 'LIA5', 'LIA6',
  'L2B1', 'L2B2', 'L2B3', 'L2B4',
  'L3C1', 'L3C2', 'L3C3',
  'L4D1', 'L4D2', 'L4D3',
  'L5E1', 'L5E2', 'L5E3', 'L5E4', 'L5E5',
];

export interface PlanStep {
  id: string;                 // stable, plan-assigned (e.g. "s1", "s2")
  title: string;              // short label shown on the hex
  description?: string;       // longer instruction for the sub-agent
  owner: AgentId;             // which sub-agent runs it
  dependsOn: string[];        // ids of prior steps; empty for roots
  status: StepStatus;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
  evaluationId?: string;      // latest Judge evaluation for this step
  attempt: number;
  // Art tile chosen by the plan agent. Optional so older plans without
  // it still render — MapCanvas falls back to a stable hash pick when
  // absent.
  tile?: TileId;
  // Free-form text the sub-agent (or system) left on the step, e.g. a
  // one-liner status the head bubble can show.
  bubbleText?: string;
  bubbleUpdatedAt?: number;
}

// ─── Turn transcript ──────────────────────────────────────────────
// One sub-agent invocation may contain several tool round-trips before
// the final assistant text. Scheduler passes a summary of the whole
// turn to Judge so verdicts can be based on tool activity, not just
// the final reply. Also surfaced to the UI so the step modal can show
// what actually happened.

export interface ToolInvocation {
  name: string;
  argsJson: string;    // raw arguments string (already stringified by the model)
  result: string;      // truncated stringified return value
  ok: boolean;         // false when the tool threw / returned "error: …"
  ms: number;
}

export interface TurnSummary {
  reply: string;
  tools: ToolInvocation[];
  iterations: number;
  latencyMs: number;
}

// ─── Judge Agent contract ──────────────────────────────────────────
// A subset of the Python Judge Agent's EvaluationResponse — we keep
// what the UI actually renders. Full response lives in evaluations
// server-side; the wire type stays tight.

export type Verdict = 'PASS' | 'WARN' | 'HOLD' | 'DEVIATE' | 'BLOCK' | 'REVIEW';

export type NextAction =
  | 'CONTINUE'
  | 'CONTINUE_WITH_LOG'
  | 'RETRY_STEP'
  | 'REPLAN'
  | 'REPAIR_EXECUTION'
  | 'HUMAN_REVIEW';

export type EvaluationOutcome = 'succeeded' | 'failed' | 'pending';

// A human decision on a REVIEW evaluation. `pending` means we're still
// waiting on the user; the other two record what they chose.
export type ReviewDecision = 'pending' | 'approved' | 'rejected';

export interface Evaluation {
  id: string;
  agentId: AgentId;
  taskId?: string;
  taskTitle?: string;
  requestedAt: number;
  completedAt?: number;
  outcome: EvaluationOutcome;
  // Present iff outcome === 'succeeded'.
  verdict?: Verdict;
  nextAction?: NextAction;
  confidence?: number;
  progressScore?: number;
  reasonCode?: string;
  instruction?: string;
  advancePlan?: boolean;
  requiresHumanReview?: boolean;
  evidence?: string[];
  // Attempt counter — 1 for the first evaluation, incremented on retries.
  attempt: number;
  reviewDecision?: ReviewDecision;
  // Failure branch — set when outcome === 'failed' (or the daemon crashed).
  errorCode?: string;
  errorMessage?: string;
  // Snapshot of the sub-agent's turn that Judge scored. Optional so the
  // wire type stays backward compatible; new records populate it so the
  // UI can render "here's what actually happened" next to the verdict.
  turn?: TurnSummary;
}

// Wire events: bridge -> web
export type ServerEvent =
  | { type: 'snapshot'; state: WorldState }
  | { type: 'agent.changed'; agent: AgentSprite }
  | { type: 'edge.added'; edge: Edge }
  | { type: 'edge.removed'; edgeId: string }
  | { type: 'task.updated'; task: Task }
  | { type: 'chat.message'; agentId: AgentId; sessionId: string; role: 'user' | 'agent' | 'system'; text: string; at: number }
  | { type: 'evaluation.updated'; evaluation: Evaluation }
  | { type: 'plan.updated'; title: string; steps: PlanStep[] }
  | { type: 'step.updated'; step: PlanStep }
  // Session lifecycle: a fresh plan session started (archives any prior
  // one to SQLite); web should replace local chats/steps/evaluations.
  | { type: 'session.reset'; sessionId: string; startedAt: number }
  // Server pushing the archived session index so the picker can render
  // past projects. Includes the currently-active session at the end.
  | { type: 'sessions.list'; sessions: PlanSessionSummary[] }
  | { type: 'session.detail'; session: PlanSession }
  // Backend infrastructure status. UI surfaces these as banners / toasts
  // so daemon crashes and gateway outages are visible to the user (not
  // just buried in a step's bubbleText).
  | { type: 'system.status'; status: SystemStatus }
  // One-shot notifications routed to the toast center — Judge failures,
  // tool errors, generic soft-fail messages that don't map to a status
  // dimension.
  | { type: 'toast'; toast: Toast };

// ─── System-status dimensions ─────────────────────────────────────
// Web renders every dimension whose state !== 'ok' as a top-of-page
// banner; 'ok' dimensions are silent. New dimensions can be added
// without breaking older clients (the UI just skips unknown ones).

export type SystemDimension = 'dsh' | 'llm' | 'judge' | 'ws';
export type SystemState = 'ok' | 'degraded' | 'down';

export interface SystemStatus {
  dimension: SystemDimension;
  state: SystemState;
  detail?: string;       // human-readable "why", e.g. "daemon exited (code=1)"
  updatedAt: number;
}

export type ToastLevel = 'info' | 'warn' | 'error';

export interface Toast {
  id: string;
  level: ToastLevel;
  title: string;
  body?: string;
  at: number;
  ttlMs?: number;        // client hides after this; 0/undefined = manual dismiss
}

// Wire commands: web -> harness runtime.
// The runtime's web-transport plugin owns the receiving end; every
// command translates to a DSH-service call (plan.send → new agent
// session; agent.reply → prompt current session; …).
export type ClientCommand =
  | { type: 'plan.send'; text: string }
  | { type: 'session.history'; agentId: AgentId }
  | {
      type: 'step.review.decide';
      stepId: string;
      decision: 'approved' | 'rejected';
    }
  | {
      // The user speaks directly to a sub-agent through a hex bubble.
      // web-transport routes the text into that agent's session log.
      type: 'agent.reply';
      agentId: AgentId;
      text: string;
    }
  | { type: 'sessions.list' }
  | { type: 'session.get'; id: string };

export interface ChatTurn {
  role: 'user' | 'agent' | 'system';
  text: string;
  at: number;
}

// ─── Plan sessions ────────────────────────────────────────────────
// A "plan session" is one user goal + everything it produced (plan
// agent chat, sub-agent chats, steps, evaluations). Every plan.send
// opens a new one and archives the previous session to SQLite.

export interface PlanSessionSummary {
  id: string;
  title: string;       // planTitle if the agent called submit_plan, else user text
  startedAt: number;
  endedAt: number | null;  // null for the active session
}

export interface PlanSession extends PlanSessionSummary {
  chats: Record<AgentId, ChatTurn[]>;
  steps: PlanStep[];
  evaluations: Evaluation[];
}

// ─── Wire validation ──────────────────────────────────────────────
// We keep the shared package dependency-free (no zod) so it stays cheap
// for the web bundle. These hand-rolled guards do enough to catch
// version-skew bugs — an unknown or malformed event returns null and
// callers should log + drop it, not throw.

const SERVER_EVENT_TYPES = new Set<string>([
  'snapshot',
  'agent.changed',
  'edge.added',
  'edge.removed',
  'task.updated',
  'chat.message',
  'evaluation.updated',
  'plan.updated',
  'step.updated',
  'session.reset',
  'sessions.list',
  'session.detail',
  'system.status',
  'toast',
]);

const CLIENT_COMMAND_TYPES = new Set<string>([
  'plan.send',
  'session.history',
  'step.review.decide',
  'agent.reply',
  'sessions.list',
  'session.get',
]);

export function isServerEvent(x: unknown): x is ServerEvent {
  if (typeof x !== 'object' || x === null) return false;
  const t = (x as { type?: unknown }).type;
  return typeof t === 'string' && SERVER_EVENT_TYPES.has(t);
}

export function isClientCommand(x: unknown): x is ClientCommand {
  if (typeof x !== 'object' || x === null) return false;
  const t = (x as { type?: unknown }).type;
  return typeof t === 'string' && CLIENT_COMMAND_TYPES.has(t);
}
