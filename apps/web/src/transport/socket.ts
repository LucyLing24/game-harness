import type { ClientCommand, ServerEvent } from '@game-harness/shared';
import { isServerEvent } from '@game-harness/shared';

// HarnessSocket
//
// The web's one-way ticket into the harness runtime. Since the Phase-9
// migration there is no separate bridge process — the WS endpoint on
// /ws is served by the dsh-plugin-web-transport plugin running INSIDE
// the DSH runtime. From the browser's point of view the transport is
// still just "a websocket at /ws" so we keep this abstraction thin.
//
// Reconnect policy: exponential backoff capped at 15s. Every reconnect
// also resurfaces the runtime's snapshot (the transport plugin re-sends
// on every fresh connection), so the UI heals from a runtime restart
// without any state on the client.

type Listener = (e: ServerEvent) => void;

export class HarnessSocket {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private retry = 0;
  // Notified when parsing fails — App wires this to the toast center so
  // users see version-skew immediately instead of a silently-broken UI.
  private badMessageListeners = new Set<(msg: string) => void>();

  connect(onState: (connected: boolean) => void) {
    // Idempotent: React StrictMode double-invokes mount effects in dev.
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      if (this.ws.readyState === WebSocket.OPEN) onState(true);
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.retry = 0;
      onState(true);
    };
    ws.onclose = () => {
      onState(false);
      if (this.ws === ws) this.ws = null;
      const delay = Math.min(15_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(onState), delay);
    };
    ws.onerror = () => ws.close();
    ws.onmessage = (ev) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(ev.data);
      } catch (err) {
        this.notifyBad(`malformed JSON: ${(err as Error).message}`);
        return;
      }
      if (!isServerEvent(parsed)) {
        this.notifyBad(
          `unrecognized event type "${(parsed as { type?: unknown })?.type ?? '(none)'}" — runtime and web may be out of sync`,
        );
        return;
      }
      this.listeners.forEach((l) => l(parsed));
    };
  }

  send(cmd: ClientCommand) {
    this.ws?.send(JSON.stringify(cmd));
  }

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  onBadMessage(l: (msg: string) => void) {
    this.badMessageListeners.add(l);
    return () => this.badMessageListeners.delete(l);
  }

  private notifyBad(msg: string) {
    if (this.badMessageListeners.size === 0) {
      // eslint-disable-next-line no-console
      console.warn('[harness-socket] bad message', msg);
      return;
    }
    for (const l of this.badMessageListeners) l(msg);
  }
}

// Process-wide singleton. Every hook / component reaches for THIS
// instance; test doubles construct their own HarnessSocket.
export const harness = new HarnessSocket();
