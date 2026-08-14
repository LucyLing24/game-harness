/**
 * Web transport cordis plugin.
 *
 * Mounts a `/ws` endpoint that speaks the ServerEvent/ClientCommand
 * protocol our React web has always spoken. The plugin's job is:
 *   • Own a Projector — DSH events fan into ServerEvent broadcasts
 *   • Own a WebSocket server (either standalone or attached to
 *     host-webserver when present)
 *   • Consume ClientCommand frames and dispatch to the appropriate
 *     DSH services (harness prompt / plan-executor / etc)
 *
 * Every DSH-specific injection is done through ctx.get(name) so the
 * plugin degrades gracefully when a service is not mounted (e.g. tests
 * that only wire projector).
 *
 * @module @game-harness/dsh-plugin-web-transport
 */

import { createServer, type Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { Context } from '@deepseek-ai/cordis';
import type {
  ClientCommand,
  ServerEvent,
  SystemStatus,
} from '@game-harness/shared';
import { isClientCommand } from '@game-harness/shared';
import { Projector, type InboundEvent } from './projector.js';
import { translate } from './translator.js';

export { Projector } from './projector.js';
export type { InboundEvent } from './projector.js';
export { translate } from './translator.js';
export type { TranslatedAction } from './translator.js';

export const name = 'game-harness-web-transport';
// Optional deps — we DO NOT hard-inject so tests can mount just this
// plugin without wiring the whole DSH tree. Runtime lookups via ctx.get()
// return undefined when the service isn't there.
export const inject: string[] = [];

// ─── Config ───────────────────────────────────────────────────────

export interface Config {
  /**
   * When set, we bind our own HTTP server on this port and serve /ws
   * from it. When unset, we attempt to attach to
   * `ctx.get('webserver')` (dsh-host-webserver) and only fall back to
   * standalone if that fails. Default 7173 to match the legacy bridge
   * so the web's Vite proxy keeps working during transition.
   */
  port?: number;
  /** Origin allowed to connect. Default matches vite dev. */
  allowOrigin?: string;
  /** Max ClientCommand payload size in bytes. Default 8_000. */
  maxTextBytes?: number;
}

// ─── DSH service shims ───────────────────────────────────────────
// Every consumed service is looked up loosely (ctx.get returns
// undefined when the plugin isn't mounted); we degrade rather than
// throw so this transport can boot in isolation for tests.

// The public GameHarnessService lives in dsh-plugin-session-host —
// importing here gives us the interface without a runtime coupling
// (session-host is only a peer dep, not a hard one).
import type { GameHarnessService } from '@game-harness/dsh-plugin-session-host';

interface ExecutorLikeService {
  resolveReview(stepId: string, decision: 'approved' | 'rejected'): void;
}

// ─── Plugin entry ─────────────────────────────────────────────────

export function apply(ctx: Context, config: Config = {}): void {
  const port = config.port ?? 7173;
  const maxTextBytes = config.maxTextBytes ?? 8_000;
  const projector = new Projector();
  const clients = new Set<WebSocket>();

  const broadcast = (event: ServerEvent) => {
    const payload = JSON.stringify(event);
    for (const c of clients) {
      if (c.readyState === WebSocket.OPEN) c.send(payload);
    }
  };

  const fanOut = (events: ServerEvent[]) => {
    for (const e of events) broadcast(e);
  };

  // ── Subscribe to DSH-side events. `ctx.on` may not exist in a
  // stripped test context; skip gracefully.
  const on = (
    ctx as unknown as {
      on?: (evt: string, cb: (...args: unknown[]) => void) => () => void;
    }
  ).on;
  const evtNames: Array<InboundEvent['type']> = [
    'session/message',
    'subagent.started',
    'subagent.finished',
    'route/updated',
    'map/projected',
    'step/updated',
    'judge/verdict',
    'worker/status',
    'session.reset',
    'sessions.list',
    'system.status',
    'toast',
  ];
  const disposers: Array<() => void> = [];
  if (on) {
    for (const evt of evtNames) {
      disposers.push(
        on(evt, (payload) => {
          const inbound = normalizeEvent(evt, payload);
          if (!inbound) return;
          fanOut(projector.project(inbound));
        }),
      );
    }
    // Real DSH sessions emit `session/event` with (session, event) args.
    // Translate the user/assistant/tool-result variants into the
    // `session/message` shape the projector already consumes. Without
    // this bridge the planner's replies would never reach the web UI.
    disposers.push(
      on('session/event', (...args) => {
        const [session, event] = args as [
          { id?: string; header?: { id?: string } },
          {
            type: string;
            data?: { message?: { role?: string; content?: unknown[] } } & Record<string, unknown>;
          },
        ];
        if (!event || typeof event !== 'object') return;
        const surfaceType = event.type;
        if (
          surfaceType !== 'assistant/message' &&
          surfaceType !== 'user/message' &&
          surfaceType !== 'tool/result'
        )
          return;
        const dataMsg = event.data?.message as { role?: string; content?: unknown[] } | undefined;
        // user/message and tool/result carry the message at event.data itself;
        // assistant/message wraps under event.data.message.
        const message =
          surfaceType === 'assistant/message'
            ? dataMsg
            : (event.data as { role?: string; content?: unknown[] } | undefined);
        if (!message || !Array.isArray(message.content)) return;
        const text = flattenContentToText(message.content);
        if (!text) return;
        const sessionId = session?.id ?? session?.header?.id ?? 'unknown';
        const role: 'user' | 'assistant' | 'system' =
          surfaceType === 'assistant/message'
            ? 'assistant'
            : surfaceType === 'user/message'
              ? 'user'
              : 'system';
        // Map planner's session id → the fixed sprite id 'plan' the UI knows.
        const agentId = sessionId.startsWith('planner-session-') ? 'plan' : sessionId;
        const inbound: InboundEvent = {
          type: 'session/message',
          agentId,
          sessionId,
          role,
          text,
          at: Date.now(),
        };
        fanOut(projector.project(inbound));
      }),
    );
  }

  // ── HTTP + WS server. Attach to dsh-host-webserver if available, else
  // bind our own port. Runtime service lookup is defensive: not every
  // deployment mounts the webserver plugin.
  const webserver = (
    ctx as unknown as {
      get?: <T>(name: string) => T | undefined;
    }
  ).get?.<{ server: Server; addWebSocketPath?: (path: string, handler: (ws: WebSocket) => void) => () => void }>('webserver');
  let ownServer: Server | null = null;
  let wss: WebSocketServer;
  if (webserver?.server) {
    wss = new WebSocketServer({ server: webserver.server, path: '/ws' });
  } else {
    ownServer = createServer();
    wss = new WebSocketServer({ server: ownServer, path: '/ws' });
    ownServer.listen(port, '127.0.0.1');
  }

  wss.on('connection', (ws) => {
    clients.add(ws);
    // Prime the new client with a snapshot + sessions index + boot-time
    // system statuses. Everything else arrives via broadcast.
    ws.send(JSON.stringify(projector.snapshot()));
    ws.send(
      JSON.stringify({
        type: 'sessions.list',
        sessions: projector.listSessions(),
      } satisfies ServerEvent),
    );
    for (const s of resolveBootStatuses()) {
      ws.send(JSON.stringify(s));
    }

    ws.on('message', (raw) => {
      // Defensive: cap on wire size + best-effort JSON.
      const text = raw.toString('utf8');
      if (text.length > maxTextBytes) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return;
      }
      if (!isClientCommand(parsed)) return;
      const action = translate(parsed as ClientCommand);
      dispatch(ctx, action, projector, ws);
    });

    ws.on('close', () => clients.delete(ws));
  });

  // Publish the projector so other plugins / tests can introspect it.
  ctx.reflect.provide('webTransport', { projector });

  ctx.effect(() => () => {
    for (const d of disposers) d();
    for (const c of clients) c.close();
    clients.clear();
    wss.close();
    if (ownServer) ownServer.close();
  });
}

apply.inject = inject;
export default apply;

// ─── Command dispatch ────────────────────────────────────────────

function dispatch(
  ctx: Context,
  action: ReturnType<typeof translate>,
  projector: Projector,
  ws: WebSocket,
): void {
  const get = (ctx as unknown as { get?: <T>(n: string) => T | undefined }).get;
  const harness = get?.<GameHarnessService>('gameHarness');
  const executor = get?.<ExecutorLikeService>('planExecutor');

  switch (action.action) {
    case 'start-session':
      void harness?.startNewSession(action.text);
      return;
    case 'continue-plan':
      void harness?.promptCurrent(action.text);
      return;
    case 'append-agent-user':
      harness?.appendUserTurn(action.agentId, action.text);
      return;
    case 'resolve-review':
      executor?.resolveReview(action.stepId, action.decision);
      return;
    case 'send-history': {
      const history = projector.chatFor(action.agentId);
      for (const t of history) {
        ws.send(
          JSON.stringify({
            type: 'chat.message',
            agentId: action.agentId,
            sessionId: 'main',
            role: t.role,
            text: t.text,
            at: t.at,
          } satisfies ServerEvent),
        );
      }
      return;
    }
    case 'list-sessions':
      ws.send(
        JSON.stringify({
          type: 'sessions.list',
          sessions: harness?.listSessions() ?? projector.listSessions(),
        } satisfies ServerEvent),
      );
      return;
    case 'get-session': {
      const session = harness?.getSession(action.id);
      if (session) {
        ws.send(
          JSON.stringify({
            type: 'session.detail',
            session: session as never,
          } satisfies ServerEvent),
        );
      }
      return;
    }
    case 'noop':
      return;
  }
}

// ─── Utility ────────────────────────────────────────────────────

/** Cast the raw event payload from ctx.on's untyped emitter into
 *  an `InboundEvent` shape. Wrong-shape payloads return null and the
 *  broadcaster drops them silently — a stronger type-check would need
 *  to import DSH's runtime schemas, which we're deliberately avoiding. */
function normalizeEvent(
  name: InboundEvent['type'],
  payload: unknown,
): InboundEvent | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const p = payload as Record<string, unknown>;
  // The payload usually already contains the `type` field; if not, we
  // synthesize it from the event name.
  if (!p.type) (p as { type: unknown }).type = name;
  return p as unknown as InboundEvent;
}

/** Flatten a DSH ContentBlock[] into a plain-text projection: keep the
 *  `text` blocks concatenated; describe tool-use / tool-result blocks in
 *  a compact form so the chat UI still surfaces what happened without
 *  needing to render them structurally. */
function flattenContentToText(blocks: unknown[]): string {
  const parts: string[] = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object') continue;
    const b = raw as { type?: string; text?: string; name?: string };
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
    else if (b.type === 'tool_use' || b.type === 'tool-use')
      parts.push(`[tool call: ${b.name ?? 'unknown'}]`);
    else if (b.type === 'tool_result' || b.type === 'tool-result')
      parts.push(`[tool result]`);
  }
  return parts.join('\n').trim();
}

/** Optional at-boot system-status frames pushed to fresh clients. */
function resolveBootStatuses(): ServerEvent[] {
  const now = Date.now();
  const dims: Array<Pick<SystemStatus, 'dimension' | 'state' | 'detail'>> = [
    { dimension: 'dsh', state: 'ok', detail: 'DSH runtime up' },
  ];
  return dims.map(
    (d) =>
      ({
        type: 'system.status',
        status: { ...d, updatedAt: now },
      }) satisfies ServerEvent,
  );
}
