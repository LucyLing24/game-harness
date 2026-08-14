import { useEffect } from 'react';
import { useWorld } from '../../state/world';

// ToastCenter
//
// Bottom-right stack of transient notifications. Backend pushes them via
// `type: 'toast'` events (Judge failures, tool errors, unrecognized wire
// versions, etc). Each toast either auto-dismisses after ttlMs or waits
// for a manual close.

const LEVEL_STYLE: Record<
  string,
  { bg: string; border: string; fg: string }
> = {
  info: {
    bg: 'rgba(60, 100, 180, 0.10)',
    border: 'rgba(60, 100, 180, 0.35)',
    fg: '#1e3a63',
  },
  warn: {
    bg: 'rgba(220, 160, 0, 0.14)',
    border: 'rgba(220, 160, 0, 0.55)',
    fg: '#7a5300',
  },
  error: {
    bg: 'rgba(220, 60, 60, 0.14)',
    border: 'rgba(220, 60, 60, 0.55)',
    fg: '#7a1a1a',
  },
};

export function ToastCenter() {
  const { toasts, dismissToast } = useWorld();

  useEffect(() => {
    if (toasts.length === 0) return;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    for (const t of toasts) {
      if (!t.ttlMs || t.ttlMs <= 0) continue;
      const remaining = Math.max(0, t.ttlMs - (Date.now() - t.at));
      timers.push(setTimeout(() => dismissToast(t.id), remaining));
    }
    return () => timers.forEach(clearTimeout);
  }, [toasts, dismissToast]);

  if (toasts.length === 0) return null;

  return (
    <div
      data-testid="toast-center"
      style={{
        position: 'absolute',
        // Sit to the left of the chat panel (which is right:16, width:300).
        // Prevents the toast stack from covering the chat's reply input.
        bottom: 16,
        right: 332,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        zIndex: 30,
        maxWidth: 340,
        pointerEvents: 'none',
      }}
    >
      {toasts.map((t) => {
        const style = LEVEL_STYLE[t.level] ?? LEVEL_STYLE.info!;
        return (
          <div
            key={t.id}
            role="alert"
            data-level={t.level}
            style={{
              background: style.bg,
              border: `1px solid ${style.border}`,
              color: style.fg,
              padding: '8px 12px',
              borderRadius: 8,
              fontSize: 12,
              boxShadow: '0 4px 12px rgba(30, 30, 40, 0.08)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              backdropFilter: 'blur(6px)',
              pointerEvents: 'auto',
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, marginBottom: t.body ? 4 : 0 }}>
                {t.title}
              </div>
              {t.body && (
                <div style={{ opacity: 0.85, whiteSpace: 'pre-wrap' }}>
                  {t.body}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="dismiss"
              style={{
                background: 'transparent',
                border: 'none',
                color: style.fg,
                cursor: 'pointer',
                fontSize: 16,
                lineHeight: 1,
                padding: 0,
              }}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
