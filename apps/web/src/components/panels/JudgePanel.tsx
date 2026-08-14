import { useMemo } from 'react';
import type { Evaluation, Verdict } from '@game-harness/shared';
import { useWorld } from '../../state/world';
import { harness } from '../../transport/socket';
import { MarkdownBody } from '../chrome/MarkdownBody';

// Verdict color scheme — kept in sync with the badge on StepBoard so the
// two panels feel like the same UI.
export const VERDICT_COLOR: Record<Verdict, string> = {
  PASS: 'var(--good)',
  WARN: '#e0a437',
  HOLD: '#eab308',
  DEVIATE: 'var(--warn)',
  BLOCK: 'var(--bad)',
  REVIEW: 'var(--bad)',
};

function fmtConfidence(c: number | undefined) {
  if (c == null) return '';
  return `${Math.round(c * 100)}%`;
}

function relativeTime(then: number) {
  const dt = Date.now() - then;
  if (dt < 60_000) return `${Math.max(1, Math.floor(dt / 1000))}s ago`;
  if (dt < 3_600_000) return `${Math.floor(dt / 60_000)}m ago`;
  return `${Math.floor(dt / 3_600_000)}h ago`;
}

function EvaluationRow({ ev }: { ev: Evaluation }) {
  const needsReview =
    ev.outcome === 'succeeded' && ev.reviewDecision === 'pending';
  const outcomeLabel =
    ev.outcome === 'pending'
      ? 'JUDGING'
      : ev.outcome === 'failed'
        ? `FAILED · ${ev.errorCode ?? ''}`
        : (ev.verdict ?? '');
  const color =
    ev.outcome === 'succeeded' && ev.verdict
      ? VERDICT_COLOR[ev.verdict]
      : ev.outcome === 'failed'
        ? 'var(--bad)'
        : 'var(--muted)';

  return (
    <div
      data-testid={`evaluation-${ev.id}`}
      data-verdict={ev.verdict ?? ev.outcome}
      data-review={ev.reviewDecision ?? 'none'}
      style={{
        border: `1px solid ${needsReview ? 'var(--bad)' : 'var(--border)'}`,
        borderRadius: 10,
        padding: '8px 10px',
        fontSize: 12,
        background: 'var(--paper)',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        boxShadow: '0 1px 0 rgba(60, 60, 67, 0.06)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span style={{ color: 'var(--accent)', fontSize: 11, letterSpacing: 1 }}>
          [{ev.agentId}]
        </span>
        <span style={{ color: 'var(--muted)', fontSize: 10 }}>
          #{ev.attempt} · {relativeTime(ev.requestedAt)}
        </span>
      </div>
      <div style={{ color: 'var(--ink)' }}>{ev.taskTitle ?? '(no task)'}</div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span
          style={{
            padding: '1px 8px',
            background: color,
            color: '#ffffff',
            fontSize: 10,
            letterSpacing: 1,
            borderRadius: 6,
          }}
        >
          {outcomeLabel}
        </span>
        {ev.confidence != null && (
          <span style={{ color: 'var(--muted)', fontSize: 10 }}>
            conf {fmtConfidence(ev.confidence)}
          </span>
        )}
      </div>
      {ev.instruction && (
        <div style={{ color: 'var(--muted)', fontSize: 10 }}>
          <MarkdownBody text={ev.instruction} compact color="var(--muted)" />
        </div>
      )}
      {ev.evidence && ev.evidence.length > 0 && (
        <details style={{ fontSize: 10, color: 'var(--muted)' }}>
          <summary style={{ cursor: 'pointer' }}>evidence ({ev.evidence.length})</summary>
          <ul style={{ margin: '4px 0 0 12px', padding: 0 }}>
            {ev.evidence.map((e, i) => (
              <li key={i}>
                <MarkdownBody text={e} compact color="var(--muted)" />
              </li>
            ))}
          </ul>
        </details>
      )}
      {needsReview && ev.taskId && (
        <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
          <button
            data-testid={`review-approve-${ev.id}`}
            style={{ flex: 1, fontSize: 10, padding: 4 }}
            onClick={() => {
              harness.send({
                type: 'step.review.decide',
                stepId: ev.taskId!,
                decision: 'approved',
              });
            }}
          >
            Approve
          </button>
          <button
            data-testid={`review-reject-${ev.id}`}
            style={{ flex: 1, fontSize: 10, padding: 4 }}
            onClick={() => {
              harness.send({
                type: 'step.review.decide',
                stepId: ev.taskId!,
                decision: 'rejected',
              });
            }}
          >
            Reject
          </button>
        </div>
      )}
      {ev.reviewDecision && ev.reviewDecision !== 'pending' && (
        <div style={{ fontSize: 10, color: 'var(--muted)' }}>
          human: {ev.reviewDecision === 'approved' ? 'approved' : 'rejected'}
        </div>
      )}
    </div>
  );
}

export function JudgePanel() {
  const { evaluations } = useWorld();
  // Reverse so newest sit on top — matches how the ChatPanel scrolls.
  const rows = useMemo(
    () => [...evaluations].sort((a, b) => b.requestedAt - a.requestedAt),
    [evaluations],
  );
  const pendingReview = rows.filter(
    (r) => r.outcome === 'succeeded' && r.reviewDecision === 'pending',
  ).length;

  if (rows.length === 0) {
    return (
      <div style={{ padding: 14, color: 'var(--muted)', fontSize: 12 }}>
        No evaluations yet.
      </div>
    );
  }

  return (
    <div
      data-testid="judge-panel"
      style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {pendingReview > 0 && (
        <div
          data-testid="review-badge"
          style={{
            background: 'var(--bad)',
            color: '#ffffff',
            padding: '4px 8px',
            fontSize: 11,
            letterSpacing: 1,
            textAlign: 'center',
            borderRadius: 8,
          }}
        >
          {pendingReview} pending human review
        </div>
      )}
      {rows.map((ev) => (
        <EvaluationRow key={ev.id} ev={ev} />
      ))}
    </div>
  );
}
