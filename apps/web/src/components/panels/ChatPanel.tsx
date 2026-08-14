import { useEffect, useRef, useState } from 'react';
import { useWorld } from '../../state/world';
import { harness } from '../../transport/socket';
import { MarkdownBody } from '../chrome/MarkdownBody';

export function ChatPanel() {
  const { selectedAgent, chats, selectAgent } = useWorld();
  const [text, setText] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  // When nothing is selected we surface the plan agent so the panel is
  // never blank. The header still shows which agent is active; picking a
  // worker bubble on the map swaps to that agent.
  const target = selectedAgent ?? 'plan';
  const isPlan = target === 'plan';
  const turns = chats[target] ?? [];

  // Auto-scroll to bottom whenever a new turn lands. Uses turns.length as
  // the trigger so appending arrays (immutable state) still re-fires.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [turns.length, target]);

  // Esc returns to the plan view — quicker than clicking the ← button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (selectedAgent) selectAgent(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedAgent, selectAgent]);

  return (
    <div
      data-testid="chat-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        padding: 14,
        gap: 10,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: 6,
          borderBottom: '1px dashed var(--border)',
        }}
      >
        <div style={{ fontSize: 15, color: 'var(--accent)', letterSpacing: 1 }}>
          ◈ {target}
        </div>
        {selectedAgent && !isPlan && (
          <button
            type="button"
            onClick={() => selectAgent(null)}
            aria-label="back to plan"
            title="back to plan"
            style={{ padding: '2px 10px', fontSize: 11, borderRadius: 8 }}
          >
            ← plan
          </button>
        )}
      </div>
      <div
        ref={scrollRef}
        data-testid="chat-scroll"
        style={{
          flex: 1,
          overflowY: 'auto',
          border: '1px solid var(--border)',
          borderRadius: 10,
          background: 'var(--paper)',
          padding: 10,
          fontSize: 13,
          lineHeight: 1.55,
        }}
      >
        {turns.length === 0 && (
          <div style={{ color: 'var(--muted)' }}>(no messages yet)</div>
        )}
        {turns.map((t, i) => (
          <div key={i} style={{ marginBottom: 8 }}>
            <span
              style={{
                color:
                  t.role === 'user'
                    ? 'var(--good)'
                    : t.role === 'agent'
                      ? 'var(--ink)'
                      : 'var(--muted)',
                fontSize: 11,
                letterSpacing: 1,
                marginRight: 4,
              }}
            >
              {t.role === 'user' ? 'YOU' : t.role === 'agent' ? 'AGENT' : 'SYS'}
            </span>
            {t.role === 'agent' ? (
              <MarkdownBody text={t.text} />
            ) : (
              <span style={{ color: 'var(--ink)', whiteSpace: 'pre-wrap' }}>
                {t.text}
              </span>
            )}
          </div>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = text.trim();
          if (!trimmed) return;
          // Both plan and sub-agent chats continue the current session
          // — no archive, no wipe. Only the top command bar starts a
          // fresh plan session via `plan.send`. The runtime routes plan
          // agent.reply to a real turn; sub-agent agent.reply just
          // appends to the chat log until the executor dispatches
          // another step.
          harness.send({
            type: 'agent.reply',
            agentId: target,
            text: trimmed,
          });
          setText('');
        }}
        style={{ display: 'flex', gap: 6 }}
      >
        <input
          data-testid={isPlan ? 'chat-plan-input' : `reply-input-${target}`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            isPlan
              ? 'Ask a follow-up (stays in this session)…'
              : `reply to ${target}…`
          }
          style={{ flex: 1 }}
        />
        <button
          type="submit"
          data-testid={isPlan ? 'chat-plan-send' : `reply-send-${target}`}
        >
          Send
        </button>
      </form>
    </div>
  );
}

