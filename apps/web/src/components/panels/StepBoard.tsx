import { useMemo } from 'react';
import type { Evaluation, PlanStep, StepStatus } from '@game-harness/shared';
import { useWorld } from '../../state/world';
import { VERDICT_COLOR } from './JudgePanel';
import { layoutSteps } from '../map/MapCanvas';
import { MarkdownBody } from '../chrome/MarkdownBody';

// Evaluations are indexed by step id (scheduler passes step.id as taskId).
// Keep the most recent completed one per step for a compact status badge.
function latestByStep(evaluations: Evaluation[]) {
  const m = new Map<string, Evaluation>();
  for (const ev of evaluations) {
    if (!ev.taskId) continue;
    const prev = m.get(ev.taskId);
    if (!prev || ev.requestedAt >= prev.requestedAt) m.set(ev.taskId, ev);
  }
  return m;
}

// Same status colours as the big map, dulled slightly so the mini graph
// reads as ambient rather than competing with it.
const DOT_COLOR: Record<StepStatus, string> = {
  pending: '#c8b48f',
  ready: '#c8b48f',
  running: '#c26b1c',
  judging: '#4a6a8a',
  blocked: '#a3341f',
  done: '#4f7a3e',
};

export function StepBoard() {
  const { steps, evaluations, selectedStepId, selectStep } = useWorld();
  const verdicts = useMemo(() => latestByStep(evaluations), [evaluations]);
  const selected = useMemo(
    () => steps.find((s) => s.id === selectedStepId) ?? null,
    [steps, selectedStepId],
  );

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          flex: 1,
          overflow: 'hidden',
          padding: 10,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <MiniStepGraph
          steps={steps}
          selectedStepId={selectedStepId}
          onSelect={(id) => selectStep(id === selectedStepId ? null : id)}
        />
      </div>
      <StepDetail
        step={selected}
        evaluation={selected ? (verdicts.get(selected.id) ?? null) : null}
      />
    </div>
  );
}

// MiniStepGraph
//
// Reuses layoutSteps() from MapCanvas so the small diagram matches the
// big map's DAG topology exactly — same depth ordering, same
// parent→child relationships. Coordinates are normalised into an SVG
// viewBox so the whole graph scales to the panel width.
function MiniStepGraph({
  steps,
  selectedStepId,
  onSelect,
}: {
  steps: PlanStep[];
  selectedStepId: string | null;
  onSelect: (id: string) => void;
}) {
  const nodes = useMemo(() => layoutSteps(steps), [steps]);
  const nodeById = useMemo(
    () => new Map(nodes.map((n) => [n.id, n])),
    [nodes],
  );

  if (steps.length === 0) {
    return (
      <div style={{ padding: 4, color: 'var(--muted)', fontSize: 12 }}>
        No steps yet.
      </div>
    );
  }

  // Bounding box of the raw world coords, plus padding so the outer
  // circles aren't clipped by the viewBox edge.
  const PAD = 40;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x);
    minY = Math.min(minY, n.y);
    maxY = Math.max(maxY, n.y);
  }
  const vbW = maxX - minX + PAD * 2;
  const vbH = maxY - minY + PAD * 2;

  return (
    <svg
      data-testid="mini-step-graph"
      viewBox={`${minX - PAD} ${minY - PAD} ${vbW} ${vbH}`}
      preserveAspectRatio="xMidYMid meet"
      style={{
        width: '100%',
        height: '100%',
        display: 'block',
        userSelect: 'none',
      }}
    >
      <defs>
        <marker
          id="mini-arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#b89860" />
        </marker>
      </defs>
      {/* Edges: parent → child arrows. */}
      {nodes.flatMap((n) =>
        n.parents.map((pid) => {
          const p = nodeById.get(pid);
          if (!p) return null;
          return (
            <line
              key={`${pid}->${n.id}`}
              x1={p.x}
              y1={p.y}
              x2={n.x}
              y2={n.y}
              stroke="#b89860"
              strokeWidth={1.5}
              strokeOpacity={0.6}
              markerEnd="url(#mini-arrow)"
            />
          );
        }),
      )}
      {/* Nodes: circle per step, colour by status. PLAN is a fixed
          neutral tint so it reads as the root and never claims focus. */}
      {nodes.map((n) => {
        const isSelected =
          !n.isPlan && n.id === selectedStepId;
        const status: StepStatus = n.isPlan
          ? 'done'
          : (n.step!.status as StepStatus);
        const color = n.isPlan ? '#8a6a2a' : DOT_COLOR[status];
        const r = isSelected ? 18 : 14;
        return (
          <g
            key={n.id}
            data-testid={n.isPlan ? 'mini-plan' : `mini-${n.id}`}
            onClick={() => {
              if (n.isPlan) return;
              onSelect(n.step!.id);
            }}
            style={{ cursor: n.isPlan ? 'default' : 'pointer' }}
          >
            <circle
              cx={n.x}
              cy={n.y}
              r={r}
              fill={color}
              stroke={isSelected ? 'var(--accent)' : '#ffffff'}
              strokeWidth={isSelected ? 4 : 2}
            />
            <text
              x={n.x}
              y={n.y + 4}
              textAnchor="middle"
              fill="#ffffff"
              fontSize={11}
              fontWeight={700}
              style={{ pointerEvents: 'none' }}
            >
              {n.isPlan ? 'P' : shortId(n.step!.id)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

// Compress step ids into 1-3 chars for the small circle label. If the
// id is numeric ("s1", "step-3") we grab the last digits; otherwise
// take the first 2 chars. Just needs to be scannable — the detail pane
// shows the full id.
function shortId(id: string): string {
  const digits = id.match(/\d+/g);
  if (digits && digits.length) return digits[digits.length - 1]!.slice(0, 3);
  return id.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase();
}

function StepDetail({
  step,
  evaluation,
}: {
  step: PlanStep | null;
  evaluation: Evaluation | null;
}) {
  return (
    <div
      data-testid="step-detail"
      style={{
        borderTop: '1px solid var(--border)',
        background: 'var(--paper)',
        padding: 12,
        fontSize: 12,
        color: 'var(--ink)',
        maxHeight: '45%',
        overflowY: 'auto',
      }}
    >
      {!step && (
        <div style={{ color: 'var(--muted)' }}>
          Click a hex or row to see the step detail.
        </div>
      )}
      {step && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
            }}
          >
            <span
              style={{
                color: 'var(--accent)',
                fontSize: 11,
                letterSpacing: 1.4,
              }}
            >
              [{step.owner}] · {step.id}
            </span>
            <span style={{ color: statusColor(step.status), fontSize: 11 }}>
              {step.status}
              {step.attempt > 0 ? ` · try #${step.attempt}` : ''}
            </span>
          </div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{step.title}</div>
          {step.description && (
            <div style={{ color: 'var(--ink-soft)', lineHeight: 1.5 }}>
              <MarkdownBody text={step.description} compact color="var(--ink-soft)" />
            </div>
          )}
          {step.dependsOn.length > 0 && (
            <div style={{ color: 'var(--muted)', fontSize: 11 }}>
              depends on: {step.dependsOn.join(', ')}
            </div>
          )}
          {step.bubbleText && (
            <div
              style={{
                background: '#fff9ec',
                border: '1px dashed var(--border)',
                borderRadius: 8,
                padding: '6px 8px',
                color: 'var(--ink-soft)',
              }}
            >
              {step.bubbleText}
            </div>
          )}
          {evaluation?.verdict && (
            <div
              style={{
                display: 'flex',
                gap: 6,
                alignItems: 'center',
                marginTop: 2,
              }}
            >
              <span
                style={{
                  padding: '1px 6px',
                  background: VERDICT_COLOR[evaluation.verdict],
                  color: '#fff9ec',
                  fontSize: 10,
                  letterSpacing: 1,
                  borderRadius: 6,
                }}
              >
                {evaluation.verdict}
              </span>
              {evaluation.confidence != null && (
                <span style={{ color: 'var(--muted)', fontSize: 10 }}>
                  {Math.round(evaluation.confidence * 100)}%
                </span>
              )}
              {evaluation.reasonCode && (
                <span style={{ color: 'var(--muted)', fontSize: 10 }}>
                  {evaluation.reasonCode}
                </span>
              )}
            </div>
          )}
          {evaluation?.instruction && (
            <div style={{ color: 'var(--ink-soft)', fontSize: 11 }}>
              <span style={{ marginRight: 4 }}>judge note:</span>
              <span style={{ display: 'inline-block', verticalAlign: 'top', maxWidth: '85%' }}>
                <MarkdownBody
                  text={evaluation.instruction}
                  compact
                  color="var(--ink-soft)"
                />
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function statusColor(s: StepStatus) {
  switch (s) {
    case 'done':
      return 'var(--good)';
    case 'running':
    case 'judging':
      return 'var(--think, #4a6a8a)';
    case 'blocked':
      return 'var(--bad)';
    default:
      return 'var(--muted)';
  }
}
