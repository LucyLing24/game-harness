import { useEffect } from 'react';
import type { StepStatus } from '@game-harness/shared';
import { useWorld } from '../../state/world';
import { harness } from '../../transport/socket';
import { MarkdownBody } from '../chrome/MarkdownBody';

// Status-driven styling shared with the head bubble on the map. Text is
// what appears in both the bubble and the modal header.
export const STATUS_STYLE: Record<StepStatus, { bg: string; text: string; ink: string }> = {
  pending: { bg: '#a78bfa', text: 'let me show you cool things', ink: '#ffffff' }, // purple
  ready:   { bg: '#a78bfa', text: 'let me show you cool things', ink: '#ffffff' },
  running: { bg: '#3b82f6', text: 'running',                     ink: '#ffffff' }, // blue
  judging: { bg: '#eab308', text: 'i wondering',                 ink: '#1a1a1a' }, // yellow
  blocked: { bg: '#ef4444', text: 'need help',                   ink: '#ffffff' }, // red
  done:    { bg: '#22c55e', text: 'done!',                       ink: '#ffffff' }, // green
};

interface Props {
  stepId: string | null;
  onClose: () => void;
  onOpenChat: (agentId: string) => void;
}

// Modal that shows the "process record" for a step. Content shape varies
// with status — running/judging show live activity, done shows verdict,
// blocked exposes Approve/Reject/Chat, pending shows what it's waiting
// on. Closes on ESC / backdrop / X.
export function StepModal({ stepId, onClose, onOpenChat }: Props) {
  const { steps, evaluations, chats } = useWorld();
  const step = stepId ? steps.find((s) => s.id === stepId) : undefined;

  useEffect(() => {
    if (!stepId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepId, onClose]);

  if (!stepId || !step) return null;

  const style = STATUS_STYLE[step.status];
  const evaluation = step.evaluationId
    ? evaluations.find((e) => e.id === step.evaluationId)
    : undefined;
  const chat = chats[step.owner] ?? [];
  // Show the last handful of turns; the full log is in the ChatPanel.
  const recent = chat.slice(-6);

  const decide = (decision: 'approved' | 'rejected') => {
    harness.send({ type: 'step.review.decide', stepId: step.id, decision });
    onClose();
  };

  return (
    <div
      data-testid="step-modal"
      onMouseDown={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(20, 22, 30, 0.35)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: 20,
      }}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Step ${step.title}`}
        style={{
          background: '#ffffff',
          borderRadius: 16,
          width: 'min(560px, 100%)',
          maxHeight: '80vh',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 20px 60px rgba(20, 22, 30, 0.35)',
        }}
      >
        {/* Header — colored strip matching status */}
        <div
          style={{
            background: style.bg,
            color: style.ink,
            padding: '14px 18px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span
              style={{
                fontSize: 10,
                letterSpacing: 2,
                opacity: 0.9,
                textTransform: 'uppercase',
              }}
            >
              {step.owner} · {step.status}
            </span>
            <span style={{ fontSize: 16, fontWeight: 600 }}>
              {style.text}
            </span>
          </div>
          <button
            data-testid="step-modal-close"
            onClick={onClose}
            aria-label="close"
            style={{
              background: 'transparent',
              border: 'none',
              color: style.ink,
              fontSize: 20,
              cursor: 'pointer',
              lineHeight: 1,
              padding: 4,
            }}
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            padding: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            overflowY: 'auto',
          }}
        >
          <section>
            <div style={sectionLabel}>Step</div>
            <div style={{ fontSize: 14, color: '#1d1d1f' }}>{step.title}</div>
            {step.description && (
              <div style={{ fontSize: 12, color: '#6e6e73', marginTop: 4 }}>
                <MarkdownBody text={step.description} compact color="#6e6e73" />
              </div>
            )}
          </section>

          {/* Status-specific content */}
          {(step.status === 'pending' || step.status === 'ready') && (
            <section>
              <div style={sectionLabel}>Waiting on</div>
              {step.dependsOn.length === 0 ? (
                <div style={muted}>Nothing — ready to run.</div>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12 }}>
                  {step.dependsOn.map((d) => (
                    <li key={d} style={{ color: '#1d1d1f' }}>
                      {d}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {step.status === 'running' && (
            <section>
              <div style={sectionLabel}>Live</div>
              <div style={{ fontSize: 12, color: '#1d1d1f' }}>
                {step.bubbleText || `${step.owner} is working…`}
              </div>
              {step.attempt > 0 && (
                <div style={{ ...muted, marginTop: 4 }}>
                  attempt {step.attempt}
                </div>
              )}
            </section>
          )}

          {step.status === 'judging' && (
            <section>
              <div style={sectionLabel}>Under review</div>
              <div style={{ fontSize: 12, color: '#1d1d1f' }}>
                Judge is checking this step's output. This usually takes a few
                seconds.
              </div>
            </section>
          )}

          {step.status === 'blocked' && (
            <section>
              <div style={sectionLabel}>Why it stopped</div>
              <div style={{ fontSize: 13, color: '#1d1d1f' }}>
                {step.bubbleText || 'This step needs your call before it can advance.'}
              </div>
              {evaluation?.reasonCode && (
                <div style={{ ...muted, marginTop: 4 }}>
                  reason · {evaluation.reasonCode}
                </div>
              )}
              {evaluation?.instruction && (
                <div style={{ marginTop: 4, fontSize: 12, color: '#1d1d1f' }}>
                  <MarkdownBody text={evaluation.instruction} compact />
                </div>
              )}
              {evaluation?.evidence && evaluation.evidence.length > 0 && (
                <details style={{ marginTop: 8, fontSize: 12 }}>
                  <summary style={{ cursor: 'pointer', color: '#6e6e73' }}>
                    evidence ({evaluation.evidence.length})
                  </summary>
                  <ul style={{ margin: '4px 0 0 14px', padding: 0 }}>
                    {evaluation.evidence.map((e, i) => (
                      <li key={i} style={{ color: '#1d1d1f' }}>
                        <MarkdownBody text={e} compact />
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}

          {step.status === 'done' && (
            <section>
              <div style={sectionLabel}>Result</div>
              {evaluation ? (
                <div style={{ fontSize: 12, color: '#1d1d1f' }}>
                  Verdict {evaluation.verdict ?? '—'}
                  {evaluation.confidence != null &&
                    ` · confidence ${Math.round(evaluation.confidence * 100)}%`}
                </div>
              ) : (
                <div style={muted}>Completed without a judge verdict.</div>
              )}
              {step.completedAt && step.startedAt && (
                <div style={{ ...muted, marginTop: 4 }}>
                  took {Math.max(1, Math.round((step.completedAt - step.startedAt) / 1000))}s
                  {step.attempt > 1 ? ` · ${step.attempt} attempts` : ''}
                </div>
              )}
            </section>
          )}

          {recent.length > 0 && (
            <section>
              <div style={sectionLabel}>Recent activity</div>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  fontSize: 12,
                  color: '#1d1d1f',
                  maxHeight: 140,
                  overflowY: 'auto',
                }}
              >
                {recent.map((t, i) => (
                  <div key={i}>
                    <span
                      style={{
                        display: 'inline-block',
                        minWidth: 44,
                        fontSize: 10,
                        letterSpacing: 1,
                        color:
                          t.role === 'user'
                            ? '#22c55e'
                            : t.role === 'agent'
                              ? '#1d1d1f'
                              : '#8e8e93',
                        marginRight: 6,
                        verticalAlign: 'top',
                      }}
                    >
                      {t.role === 'user' ? 'YOU' : t.role === 'agent' ? 'AGENT' : 'SYS'}
                    </span>
                    {t.role === 'agent' ? (
                      <div
                        style={{
                          display: 'inline-block',
                          verticalAlign: 'top',
                          maxWidth: 'calc(100% - 56px)',
                        }}
                      >
                        <MarkdownBody text={t.text} compact />
                      </div>
                    ) : (
                      <span style={{ whiteSpace: 'pre-wrap' }}>{t.text}</span>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Footer actions */}
        <div
          style={{
            padding: '12px 18px',
            borderTop: '1px solid rgba(60, 60, 67, 0.14)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 6,
          }}
        >
          {step.status === 'blocked' && (
            <>
              <button
                data-testid={`bubble-reject-${step.owner}`}
                onClick={() => decide('rejected')}
                style={btnGhost}
              >
                Reject
              </button>
              <button
                data-testid={`bubble-approve-${step.owner}`}
                onClick={() => decide('approved')}
                style={btnPrimary}
              >
                Approve
              </button>
            </>
          )}
          <button
            data-testid={`bubble-chat-${step.owner}`}
            onClick={() => {
              onOpenChat(step.owner);
              onClose();
            }}
            style={btnGhost}
          >
            Open chat
          </button>
        </div>
      </div>
    </div>
  );
}

const sectionLabel: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: 2,
  color: '#8e8e93',
  textTransform: 'uppercase',
  marginBottom: 4,
};

const muted: React.CSSProperties = {
  fontSize: 11,
  color: '#8e8e93',
};

const btnGhost: React.CSSProperties = {
  background: '#ffffff',
  color: '#1d1d1f',
  border: '1px solid rgba(60, 60, 67, 0.18)',
  borderRadius: 10,
  padding: '6px 14px',
  fontSize: 12,
  cursor: 'pointer',
  fontFamily: 'inherit',
};

const btnPrimary: React.CSSProperties = {
  background: '#1d1d1f',
  color: '#ffffff',
  border: '1px solid #1d1d1f',
  borderRadius: 10,
  padding: '6px 14px',
  fontSize: 12,
  cursor: 'pointer',
  fontFamily: 'inherit',
};
