import { useLayoutEffect, useRef } from 'react';
import { useWorld } from '../../state/world';

// SystemBanner
//
// Renders one line per infrastructure dimension whose state is not 'ok'.
// Sits pinned to the top of the viewport so users notice a Judge daemon
// crash or an OpenClaw outage without having to open dev tools.
//
// The banner's rendered height is exposed as the `--banner-height` CSS
// variable on the document root so absolutely-positioned overlays
// (brand chip, plan form) can shift down by that amount instead of
// overlapping.

const LABEL: Record<string, string> = {
  dsh: 'DSH Runtime',
  llm: 'LLM Provider',
  judge: 'Judge Agent',
  ws: 'WebSocket',
};

const STATE_COLOR: Record<string, { bg: string; fg: string; border: string; label: string }> = {
  degraded: {
    bg: 'rgba(255, 200, 0, 0.14)',
    border: 'rgba(255, 190, 0, 0.7)',
    fg: '#7a5b00',
    label: '受限',
  },
  down: {
    bg: 'rgba(255, 80, 80, 0.12)',
    border: 'rgba(255, 80, 80, 0.7)',
    fg: '#8a1414',
    label: '离线',
  },
};

export function SystemBanner() {
  const { systemStatus, connected } = useWorld();
  const rows: Array<{ dim: string; label: string; state: string; detail?: string; }> = [];

  if (!connected) {
    rows.push({
      dim: 'ws',
      label: 'Bridge WebSocket',
      state: 'down',
      detail: '未连接 · 自动重试中',
    });
  }
  for (const dim of Object.keys(systemStatus) as Array<keyof typeof systemStatus>) {
    const s = systemStatus[dim];
    if (!s || s.state === 'ok') continue;
    rows.push({
      dim,
      label: LABEL[dim] ?? dim,
      state: s.state,
      detail: s.detail,
    });
  }

  const containerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    // Publish the banner's rendered height as a CSS variable so other
    // top-anchored UI can shift down. When no rows are visible, clear
    // the variable so overlays snap back.
    const root = document.documentElement;
    if (rows.length === 0) {
      root.style.setProperty('--banner-height', '0px');
      return;
    }
    const h = containerRef.current?.getBoundingClientRect().height ?? 0;
    root.style.setProperty('--banner-height', `${Math.ceil(h)}px`);
    return () => {
      root.style.setProperty('--banner-height', '0px');
    };
  }, [rows.length, rows.map((r) => r.dim + r.state).join('|')]);

  if (rows.length === 0) return null;

  return (
    <div
      ref={containerRef}
      data-testid="system-banner"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        display: 'flex',
        flexDirection: 'column',
        zIndex: 40,
        pointerEvents: 'none',
      }}
    >
      {rows.map((r) => {
        const style = STATE_COLOR[r.state] ?? STATE_COLOR.down!;
        return (
          <div
            key={r.dim}
            role="status"
            data-dim={r.dim}
            data-state={r.state}
            style={{
              background: style.bg,
              borderBottom: `1px solid ${style.border}`,
              color: style.fg,
              padding: '6px 20px',
              fontSize: 12,
              letterSpacing: 0.5,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              pointerEvents: 'auto',
            }}
          >
            <strong style={{ fontWeight: 600 }}>
              {r.label} · {style.label}
            </strong>
            {r.detail && (
              <span style={{ opacity: 0.85 }}>{r.detail}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
