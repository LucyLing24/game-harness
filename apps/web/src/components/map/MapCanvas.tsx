// MapCanvas
//
// New semantics (post-refactor):
//   • The plan agent lives at the top vertex hex, always visible.
//   • As soon as plan calls submit_plan, the scheduler emits N PlanSteps.
//     Each step becomes one hex tile. Steps are laid out top-down by
//     depth (root step -> depth 0, children below).
//   • Sub-agent avatars ("workers") don't live on fixed hexes. Each
//     sub-agent stands on its currently RUNNING step (if any), else its
//     latest DONE step. When a worker finishes a step and moves to the
//     next, the sprite visibly hops.
//   • Judge has no worker on the map; its verdicts colour step hexes.
//   • Every worker floats a head bubble showing bubbleText. Click the
//     bubble to open a chat panel and reply to that sub-agent.
//
// Geometry, layout and pan/zoom live in sibling modules:
//   ./hex.ts             — TILE_W/H, terrain pool, hash
//   ./layoutSteps.ts     — DAG layout + worker placement
//   ./usePanZoom.ts      — pointer + wheel pan/zoom hook

import { useEffect, useMemo, useRef } from 'react';
import type { PlanStep, StepStatus } from '@game-harness/shared';
import { useWorld } from '../../state/world';
import { SkeletonAgent } from './SkeletonAgent';
import { characterFor } from './characterMap';
import { STATUS_STYLE } from '../panels/StepModal';
import {
  ALL_TILES,
  PLAN_ID,
  TILE_H,
  TILE_W,
  tileUrl,
} from './hex';
import {
  activeStepFor,
  layoutSteps,
  workerHexFor,
  type Node,
} from './layoutSteps';
import { CLAMP_SCALE, usePanZoom } from './usePanZoom';

// Re-export so existing imports (StepBoard, tests) keep working.
export { layoutSteps };
export type { Node };

// ─── PNG preload ─────────────────────────────────────────────────
let preloaded = false;
function preloadTiles() {
  if (preloaded || typeof window === 'undefined') return;
  preloaded = true;
  for (const name of ALL_TILES) {
    const img = new Image();
    img.src = tileUrl(name);
  }
}

// ─── Component ───────────────────────────────────────────────────

export interface MapCanvasProps {
  onOpenStepModal?: (stepId: string) => void;
  // Called when the user clicks a worker's head bubble. Wired by App
  // to also route the ChatPanel to that agent so clicking the bubble
  // both opens the step modal AND selects the agent for chat.
  onOpenBubble?: (agentId: string) => void;
}

export function MapCanvas({
  onOpenStepModal,
  onOpenBubble,
}: MapCanvasProps = {}) {
  const { steps = [], selectedStepId, selectStep } = useWorld();

  const nodes = useMemo(() => layoutSteps(steps), [steps]);
  const nodeById = useMemo(
    () => new Map(nodes.map((n) => [n.id, n])),
    [nodes],
  );
  // Sub-agent owners appearing in the plan (deduped, stable order).
  const owners = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of steps) {
      if (!seen.has(s.owner)) {
        seen.add(s.owner);
        out.push(s.owner);
      }
    }
    return out;
  }, [steps]);

  const containerRef = useRef<HTMLDivElement>(null);
  const { view, setView, dragging, handlers } = usePanZoom(containerRef);

  useEffect(() => { preloadTiles(); }, []);

  const fit = () => {
    const el = containerRef.current;
    if (!el || nodes.length === 0) return;
    const rect = el.getBoundingClientRect();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    nodes.forEach((n) => {
      minX = Math.min(minX, n.x - TILE_W / 2);
      maxX = Math.max(maxX, n.x + TILE_W / 2);
      minY = Math.min(minY, n.y - TILE_H / 2);
      maxY = Math.max(maxY, n.y + TILE_H / 2);
    });
    const PAD_X = 280;
    const PAD_Y = 100;
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    const usableW = Math.max(200, rect.width - PAD_X * 2);
    const usableH = Math.max(200, rect.height - PAD_Y * 2);
    const scale = CLAMP_SCALE(Math.min(usableW / w, usableH / h, 1.15));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setView({ scale, tx: -cx * scale, ty: -cy * scale });
  };

  const prevCount = useRef(0);
  useEffect(() => {
    if (nodes.length !== prevCount.current) fit();
    prevCount.current = nodes.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (e.key === '0') { fit(); e.preventDefault(); }
      if (e.key === '+' || e.key === '=') {
        setView((v) => ({ ...v, scale: CLAMP_SCALE(v.scale * 1.2) }));
      }
      if (e.key === '-' || e.key === '_') {
        setView((v) => ({ ...v, scale: CLAMP_SCALE(v.scale / 1.2) }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.length]);

  return (
    <div
      ref={containerRef}
      onMouseDown={handlers.onMouseDown}
      onMouseMove={handlers.onMouseMove}
      onMouseUp={handlers.onMouseUp}
      onMouseLeave={handlers.onMouseLeave}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background: 'transparent',
        cursor: dragging ? 'grabbing' : 'grab',
        userSelect: 'none',
        touchAction: 'none',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`,
          transformOrigin: '0 0',
          willChange: 'transform',
        }}
      >
        {/* Depend-on edges — sand-color curved arcs between parent and
            child hex. Design 2 shows sweeping rings/paths between agents;
            these arcs echo that language while still showing the DAG. */}
        <svg
          width={1}
          height={1}
          overflow="visible"
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            overflow: 'visible',
            pointerEvents: 'none',
          }}
        >
          {nodes.flatMap((n) =>
            n.parents.map((pid) => {
              const p = nodeById.get(pid);
              if (!p) return null;
              // Cubic Bézier that bulges outward — makes the connector
              // read as a sweeping path rather than a straight rail.
              const dx = n.x - p.x;
              const dy = n.y - p.y;
              const mx = (p.x + n.x) / 2;
              const my = (p.y + n.y) / 2;
              // Perpendicular offset (rotated 90°) to bow the curve.
              const len = Math.hypot(dx, dy) || 1;
              const nx = -dy / len;
              const ny = dx / len;
              const bow = Math.min(60, len * 0.25);
              const cx1 = mx + nx * bow;
              const cy1 = my + ny * bow;
              const d = `M ${p.x} ${p.y} Q ${cx1} ${cy1} ${n.x} ${n.y}`;
              return (
                <path
                  key={`${pid}->${n.id}`}
                  d={d}
                  fill="none"
                  stroke="#a1a1aa"
                  strokeOpacity={0.5}
                  strokeWidth={1.4}
                  strokeDasharray="4 7"
                  strokeLinecap="round"
                />
              );
            }),
          )}
          {/* Concentric sand rings around each hex — echoes the ground
              circles from Design 2. Positioned at the foot of the hex so
              they read as ground pattern, not tile ornament. */}
          {nodes.map((n) => (
            <g key={`ring-${n.id}`}>
              <circle
                cx={n.x}
                cy={n.y + TILE_H * 0.44}
                r={TILE_W * 0.5}
                fill="none"
                stroke="#9ca3af"
                strokeOpacity={0.4}
                strokeWidth={1.1}
                strokeDasharray="3 6"
              />
              <circle
                cx={n.x}
                cy={n.y + TILE_H * 0.44}
                r={TILE_W * 0.68}
                fill="none"
                stroke="#9ca3af"
                strokeOpacity={0.25}
                strokeWidth={1}
                strokeDasharray="2 9"
              />
            </g>
          ))}
        </svg>

        {/* Hex tiles */}
        {nodes.map((n) => {
          // OVERLAP: extend each tile by OVERLAP px on every side so
          // neighbouring hexes share a 1-2px overlap. Kills the hairline
          // seam that shows through kissing clip-path/PNG edges.
          const OVERLAP = 1.5;
          const isSelected = !n.isPlan && n.id === selectedStepId;
          // Distinguish a click from a pan: only treat mouseup as click
          // if the pointer didn't move meaningfully between down and up.
          let downX = 0;
          let downY = 0;
          return (
            <div
              key={n.id}
              data-testid={n.isPlan ? 'hex-plan' : `hex-${n.id}`}
              onMouseDown={(e) => {
                downX = e.clientX;
                downY = e.clientY;
              }}
              onMouseUp={(e) => {
                if (n.isPlan) return;
                const dx = e.clientX - downX;
                const dy = e.clientY - downY;
                if (dx * dx + dy * dy > 16) return; // treat as pan drag
                e.stopPropagation();
                selectStep(n.step!.id === selectedStepId ? null : n.step!.id);
              }}
              style={{
                position: 'absolute',
                left: n.x - TILE_W / 2 - OVERLAP,
                top: n.y - TILE_H / 2 - OVERLAP,
                width: TILE_W + OVERLAP * 2,
                height: TILE_H + OVERLAP * 2,
                animation: 'tile-in 380ms cubic-bezier(.2,.9,.3,1.2) both',
                cursor: n.isPlan ? 'default' : 'pointer',
              }}
            >
              <img
                src={tileUrl(n.tile)}
                alt=""
                draggable={false}
                style={{
                  width: '100%',
                  height: '100%',
                  display: 'block',
                  pointerEvents: 'none',
                }}
              />
              {/* Subtle selection ring (kept for the hex-click affordance;
                  status colouring lives entirely on the head bubble now). */}
              {!n.isPlan && isSelected && (
                <div
                  aria-hidden
                  style={{
                    position: 'absolute',
                    inset: 6,
                    borderRadius: 999,
                    boxShadow: '0 0 0 2px var(--accent)',
                    pointerEvents: 'none',
                  }}
                />
              )}
              {/* Step title */}
              <span
                style={{
                  position: 'absolute',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  bottom: '4%',
                  color: 'var(--ink)',
                  fontSize: 12,
                  fontWeight: 700,
                  letterSpacing: 1,
                  whiteSpace: 'nowrap',
                  textShadow: '0 1px 0 #fff, 0 0 4px #fff',
                  maxWidth: TILE_W * 0.9,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {n.isPlan ? 'PLAN' : n.step!.title}
              </span>
              {/* Step id on top-left (very small) */}
              {!n.isPlan && (
                <span
                  style={{
                    position: 'absolute',
                    top: '10%',
                    left: '20%',
                    color: 'var(--muted)',
                    fontSize: 10,
                    textShadow: '0 1px 0 #fff',
                  }}
                >
                  {n.step!.id}
                </span>
              )}
            </div>
          );
        })}

        {/* Plan avatar — permanent, on the plan hex. */}
        {(() => {
          const planNode = nodeById.get(PLAN_ID);
          if (!planNode) return null;
          const c = characterFor('plan');
          if (!c) return null;
          return (
            <div
              key="plan-avatar"
              style={{
                position: 'absolute',
                left: planNode.x - 48,
                top: planNode.y - TILE_H / 2 + 8,
                width: 96,
                height: 120,
                pointerEvents: 'none',
                filter: 'drop-shadow(0 3px 3px rgba(0,0,0,0.3))',
              }}
            >
              <SkeletonAgent
                rigDir={c.rigDir}
                rigFile={c.rigFile}
                factionScale={c.factionScale}
                status="idle"
              />
            </div>
          );
        })()}

        {/* Sub-agent avatars — one per owner, sitting on their current
            step hex. Position transitions animate so a step change looks
            like the worker walking to the next hex. */}
        {owners.map((owner) => {
          const hex = workerHexFor(owner, steps, nodeById);
          if (!hex) return null;
          const activeStep = activeStepFor(owner, steps);
          const c = characterFor(owner);
          const status: StepStatus = activeStep?.status ?? 'pending';
          const wx = hex.x - 48;
          const wy = hex.y - TILE_H / 2 + 8;
          return (
            <div
              key={`worker-${owner}`}
              style={{
                position: 'absolute',
                left: wx,
                top: wy,
                width: 96,
                height: 140,
                transition: 'left 500ms ease, top 500ms ease',
                pointerEvents: 'none',
                filter: 'drop-shadow(0 3px 3px rgba(0,0,0,0.3))',
              }}
            >
              {c && (
                <SkeletonAgent
                  rigDir={c.rigDir}
                  rigFile={c.rigFile}
                  factionScale={c.factionScale}
                  status={
                    status === 'running'
                      ? 'executing'
                      : status === 'blocked'
                        ? 'blocked'
                        : status === 'done'
                          ? 'done'
                          : status === 'judging'
                            ? 'thinking'
                            : 'idle'
                  }
                />
              )}
              {/* Head bubble — colored by status, always the same shape.
                  Click opens the process-record modal; approve/reject etc.
                  live inside that modal, not on the bubble itself. */}
              {activeStep && (() => {
                const s = STATUS_STYLE[status];
                return (
                  <button
                    data-testid={`bubble-${owner}`}
                    data-blocked={status === 'blocked' ? 'true' : 'false'}
                    data-status={status}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenBubble?.(owner);
                      onOpenStepModal?.(activeStep.id);
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                    style={{
                      position: 'absolute',
                      top: -42,
                      left: '50%',
                      transform: 'translateX(-50%)',
                      padding: '6px 12px',
                      background: s.bg,
                      color: s.ink,
                      border: 'none',
                      borderRadius: 14,
                      fontSize: 11,
                      fontWeight: 600,
                      letterSpacing: 0.3,
                      whiteSpace: 'nowrap',
                      pointerEvents: 'auto',
                      cursor: 'pointer',
                      boxShadow: '0 4px 12px rgba(20, 22, 30, 0.18)',
                      fontFamily: 'inherit',
                    }}
                    title={`${owner} · click for details`}
                  >
                    {s.text}
                    {/* Tail */}
                    <span
                      aria-hidden
                      style={{
                        position: 'absolute',
                        bottom: -4,
                        left: '50%',
                        transform: 'translateX(-50%) rotate(45deg)',
                        width: 8,
                        height: 8,
                        background: s.bg,
                      }}
                    />
                  </button>
                );
              })()}
              {/* Owner name below the sprite */}
              <span
                style={{
                  position: 'absolute',
                  bottom: -14,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  fontSize: 10,
                  letterSpacing: 1.5,
                  color: 'var(--muted)',
                  textShadow: '0 1px 0 #fff',
                }}
              >
                {owner.toUpperCase()}
              </span>
            </div>
          );
        })}
      </div>

      {/* Empty state hint over the map */}
      {steps.length === 0 && (
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, calc(-50% + 200px))',
            color: 'var(--muted)',
            fontSize: 13,
            pointerEvents: 'none',
          }}
        >
          send a request to plan and a step map will appear.
        </div>
      )}

      {/* HUD (fit/zoom) */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          display: 'flex',
          gap: 6,
          alignItems: 'center',
          fontSize: 11,
        }}
      >
        <button style={hudBtn} onClick={fit} title="Fit view (0)">Fit</button>
        <button
          style={hudBtn}
          onClick={() => setView((v) => ({ ...v, scale: CLAMP_SCALE(v.scale * 1.2) }))}
          title="Zoom in (+)"
        >
          +
        </button>
        <button
          style={hudBtn}
          onClick={() => setView((v) => ({ ...v, scale: CLAMP_SCALE(v.scale / 1.2) }))}
          title="Zoom out (-)"
        >
          −
        </button>
        <span style={{ ...hudBtn, cursor: 'default', minWidth: 44, textAlign: 'center' }}>
          ×{view.scale.toFixed(2)}
        </span>
      </div>
    </div>
  );
}

const hudBtn: React.CSSProperties = {
  background: 'var(--paper-card)',
  border: '1px solid var(--border)',
  borderRadius: 10,
  color: 'var(--ink)',
  padding: '4px 10px',
  fontSize: 12,
  cursor: 'pointer',
  fontFamily: 'inherit',
  backdropFilter: 'blur(6px)',
};