import { create } from 'zustand';
import type {
  AgentId,
  AgentSprite,
  ChatTurn,
  Edge,
  Evaluation,
  PlanSession,
  PlanSessionSummary,
  PlanStep,
  ServerEvent,
  Station,
  SystemDimension,
  SystemStatus,
  Task,
  Toast,
  WorldState,
} from '@game-harness/shared';

interface UiState extends WorldState {
  connected: boolean;
  chats: Record<AgentId, ChatTurn[]>;
  evaluations: Evaluation[];
  steps: PlanStep[];
  planTitle: string;
  selectedAgent: AgentId | null;
  selectedStepId: string | null;
  sessions: PlanSessionSummary[];
  sessionDetails: Record<string, PlanSession>;
  // Infrastructure health, one entry per known dimension. Missing keys
  // are treated as 'ok' by the UI.
  systemStatus: Record<SystemDimension, SystemStatus | undefined>;
  toasts: Toast[];
  apply: (e: ServerEvent) => void;
  setConnected: (v: boolean) => void;
  selectAgent: (id: AgentId | null) => void;
  selectStep: (id: string | null) => void;
  dismissToast: (id: string) => void;
}

const empty: WorldState = { agents: [], stations: [], edges: [], tasks: [] };

export const useWorld = create<UiState>((set) => ({
  ...empty,
  connected: false,
  chats: {},
  evaluations: [],
  steps: [],
  planTitle: '',
  selectedAgent: null,
  selectedStepId: null,
  sessions: [],
  sessionDetails: {},
  systemStatus: {
    dsh: undefined,
    llm: undefined,
    judge: undefined,
    ws: undefined,
  },
  toasts: [],
  setConnected: (v) => set({ connected: v }),
  selectAgent: (id) => set({ selectedAgent: id }),
  selectStep: (id) => set({ selectedStepId: id }),
  dismissToast: (id) =>
    set((s) => ({ ...s, toasts: s.toasts.filter((t) => t.id !== id) })),
  apply: (e) =>
    set((s) => {
      switch (e.type) {
        case 'snapshot': {
          const {
            chats: incomingChats,
            evaluations: incomingEvals,
            steps: incomingSteps,
            planTitle: incomingTitle,
            ...rest
          } = e.state;
          // A snapshot is authoritative — replace, don't merge. Merging
          // was hiding session resets: after startNewSession cleared the
          // server chats, the frontend kept its stale copy because
          // {...local, ...{}} preserved it.
          const chats = incomingChats ?? {};
          const evaluations = incomingEvals ?? [];
          const steps = incomingSteps ?? [];
          const planTitle = incomingTitle ?? '';
          return { ...s, ...rest, chats, evaluations, steps, planTitle };
        }
        case 'agent.changed': {
          const agents = s.agents.some((a) => a.id === e.agent.id)
            ? s.agents.map((a) => (a.id === e.agent.id ? e.agent : a))
            : [...s.agents, e.agent];
          return { ...s, agents };
        }
        case 'edge.added':
          return { ...s, edges: [...s.edges, e.edge] };
        case 'edge.removed':
          return { ...s, edges: s.edges.filter((x) => x.id !== e.edgeId) };
        case 'task.updated': {
          const tasks = s.tasks.some((t) => t.id === e.task.id)
            ? s.tasks.map((t) => (t.id === e.task.id ? e.task : t))
            : [...s.tasks, e.task];
          return { ...s, tasks };
        }
        case 'chat.message': {
          const prev = s.chats[e.agentId] ?? [];
          return {
            ...s,
            chats: {
              ...s.chats,
              [e.agentId]: [
                ...prev,
                { role: e.role, text: e.text, at: e.at },
              ],
            },
          };
        }
        case 'evaluation.updated': {
          const idx = s.evaluations.findIndex((x) => x.id === e.evaluation.id);
          const evaluations =
            idx === -1
              ? [...s.evaluations, e.evaluation]
              : s.evaluations.map((x, i) => (i === idx ? e.evaluation : x));
          return { ...s, evaluations };
        }
        case 'plan.updated': {
          const keep = e.steps.some((st) => st.id === s.selectedStepId);
          return {
            ...s,
            planTitle: e.title,
            steps: e.steps,
            selectedStepId: keep ? s.selectedStepId : null,
          };
        }
        case 'step.updated': {
          const idx = s.steps.findIndex((st) => st.id === e.step.id);
          const steps =
            idx === -1
              ? [...s.steps, e.step]
              : s.steps.map((st, i) => (i === idx ? e.step : st));
          return { ...s, steps };
        }
        case 'session.reset':
          // Backend archived the prior plan session and cleared its
          // runtime state. Mirror that on the client so nothing lingers.
          return {
            ...s,
            chats: {},
            evaluations: [],
            steps: [],
            planTitle: '',
            selectedStepId: null,
            selectedAgent: null,
          };
        case 'sessions.list':
          return { ...s, sessions: e.sessions };
        case 'session.detail':
          return {
            ...s,
            sessionDetails: { ...s.sessionDetails, [e.session.id]: e.session },
          };
        case 'system.status':
          return {
            ...s,
            systemStatus: {
              ...s.systemStatus,
              [e.status.dimension]: e.status,
            },
          };
        case 'toast': {
          // Cap the toast stack so a chatty backend can't grow it
          // unbounded. Newest wins; oldest drops.
          const combined = [...s.toasts, e.toast];
          return {
            ...s,
            toasts: combined.slice(-6),
          };
        }
      }
      return s;
    }),
}));

export type { AgentSprite, Edge, Evaluation, PlanStep, Station, Task };
