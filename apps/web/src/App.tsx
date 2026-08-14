import { useEffect, useState } from 'react';
import { MapCanvas } from './components/map/MapCanvas';
import { StepBoard } from './components/panels/StepBoard';
import { JudgePanel } from './components/panels/JudgePanel';
import { ChatPanel } from './components/panels/ChatPanel';
import { StepModal } from './components/panels/StepModal';
import { SystemBanner } from './components/chrome/SystemBanner';
import { ToastCenter } from './components/chrome/ToastCenter';
import { useWorld } from './state/world';
import { harness } from './transport/socket';

export default function App() {
  const {
    connected,
    setConnected,
    apply,
    selectAgent,
    selectStep,
    selectedStepId,
    evaluations,
    steps,
  } = useWorld();
  const [planInput, setPlanInput] = useState('');
  const [openPanel, setOpenPanel] = useState<'steps' | 'judge' | null>(null);

  useEffect(() => {
    const unsub = harness.subscribe(apply);
    // Wire bad-message signals into the toast center so a runtime/web
    // version mismatch is visible instead of silently ignored.
    const unsubBad = harness.onBadMessage((msg) => {
      apply({
        type: 'toast',
        toast: {
          id: `wire-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          level: 'warn',
          title: '协议不匹配',
          body: msg,
          at: Date.now(),
          ttlMs: 8000,
        },
      });
    });
    harness.connect(setConnected);
    return () => {
      unsub();
      unsubBad();
    };
  }, [apply, setConnected]);

  const submitPlan = () => {
    const t = planInput.trim();
    if (!t) return;
    harness.send({ type: 'plan.send', text: t });
    setPlanInput('');
  };

  const stepCount = steps?.length ?? 0;
  const judgeCount = evaluations?.length ?? 0;

  // Active sub-agent steps → show the dropdown alongside the input so
  // the user can either jump to an existing task or kick off a new one.
  const activeSteps = (steps ?? []).filter((s) => s.status !== 'done');
  const hasActiveTask = activeSteps.length > 0;

  return (
    <div
      style={{
        position: 'relative',
        height: '100vh',
        width: '100vw',
        overflow: 'hidden',
        background: '#ffffff',
      }}
    >
      <MapCanvas
        onOpenBubble={(agentId) => selectAgent(agentId)}
        onOpenStepModal={(stepId) => selectStep(stepId)}
      />
      <SystemBanner />
      <ToastCenter />
      {selectedStepId && (
        <StepModal
          stepId={selectedStepId}
          onClose={() => selectStep(null)}
          onOpenChat={(agentId) => selectAgent(agentId)}
        />
      )}
      {/* Top-left brand chip */}
      <div
        data-testid="brand-chip"
        data-connected={connected ? 'true' : 'false'}
        style={{
          position: 'absolute',
          top: 'calc(14px + var(--banner-height, 0px))',
          left: 16,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '6px 12px',
          background: 'var(--paper-card)',
          border: '1px solid var(--border)',
          borderRadius: 12,
          fontSize: 13,
          letterSpacing: 1,
          color: 'var(--ink-soft)',
          backdropFilter: 'blur(6px)',
          transition: 'top 180ms ease',
        }}
      >
        <span style={{ color: 'var(--accent)' }}>◆ GAME HARNESS</span>
      </div>

      {/* Top-centre command bar: always accepts a new plan; when steps
          are active, also exposes a dropdown to jump to an existing one. */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitPlan();
        }}
        style={{
          position: 'absolute',
          top: 'calc(14px + var(--banner-height, 0px))',
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'flex',
          gap: 6,
          padding: 4,
          background: 'var(--paper-card)',
          border: '1px solid var(--border)',
          borderRadius: 14,
          boxShadow: '0 4px 18px rgba(60, 60, 67, 0.10)',
          backdropFilter: 'blur(6px)',
          width: 620,
          maxWidth: 'calc(100vw - 360px)',
          alignItems: 'center',
          transition: 'top 180ms ease',
        }}
      >
        {hasActiveTask && (
          <select
            data-testid="task-select"
            defaultValue=""
            onChange={(e) => {
              const stepId = e.target.value;
              if (!stepId) return;
              const step = activeSteps.find((s) => s.id === stepId);
              if (step) selectAgent(step.owner);
              e.currentTarget.value = '';
            }}
            style={{
              border: '1px solid var(--border)',
              background: 'var(--paper)',
              fontSize: 12,
              padding: '4px 8px',
              color: 'var(--ink)',
              cursor: 'pointer',
              borderRadius: 8,
              maxWidth: 128,
            }}
            title="Jump to an active task"
          >
            <option value="" disabled>
              {activeSteps.length} active…
            </option>
            {activeSteps.map((s) => (
              <option key={s.id} value={s.id}>
                [{s.owner}] {s.title} · {s.status}
              </option>
            ))}
          </select>
        )}
        <input
          data-testid="plan-input"
          value={planInput}
          onChange={(e) => setPlanInput(e.target.value)}
          placeholder={
            hasActiveTask
              ? 'Or start a new task…'
              : 'Describe what you want plan to organise…'
          }
          style={{ flex: 1, border: 'none', background: 'transparent', fontSize: 13 }}
        />
        <button
          data-testid="plan-send"
          type="submit"
          style={{ padding: '4px 14px', fontSize: 12, borderRadius: 10 }}
        >
          Plan
        </button>
      </form>

      {/* Left column: small chips that expand into full panels. */}
      <aside
        style={{
          position: 'absolute',
          top: 'calc(68px + var(--banner-height, 0px))',
          left: 16,
          bottom: 16,
          width: openPanel ? 260 : 120,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          pointerEvents: 'none',
          transition: 'width 200ms ease, top 180ms ease',
        }}
      >
        <button
          type="button"
          onClick={() => setOpenPanel((p) => (p === 'steps' ? null : 'steps'))}
          style={{
            ...panelStyle,
            pointerEvents: 'auto',
            padding: '6px 10px',
            fontSize: 11,
            letterSpacing: 2,
            color: 'var(--muted)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontFamily: 'inherit',
          }}
          aria-expanded={openPanel === 'steps'}
        >
          <span>STEPS</span>
          <span style={{ color: 'var(--accent)' }}>{stepCount}</span>
        </button>
        {openPanel === 'steps' && (
          <div style={{ ...panelStyle, pointerEvents: 'auto', flex: 1 }}>
            <div style={{ overflowY: 'auto', flex: 1 }}>
              <StepBoard />
            </div>
          </div>
        )}
        <button
          type="button"
          onClick={() => setOpenPanel((p) => (p === 'judge' ? null : 'judge'))}
          style={{
            ...panelStyle,
            pointerEvents: 'auto',
            padding: '6px 10px',
            fontSize: 11,
            letterSpacing: 2,
            color: 'var(--muted)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontFamily: 'inherit',
          }}
          aria-expanded={openPanel === 'judge'}
        >
          <span>JUDGE</span>
          <span style={{ color: 'var(--accent)' }}>{judgeCount}</span>
        </button>
        {openPanel === 'judge' && (
          <div style={{ ...panelStyle, pointerEvents: 'auto', flex: 1 }}>
            <div style={{ overflowY: 'auto', flex: 1 }}>
              <JudgePanel />
            </div>
          </div>
        )}
      </aside>

      {/* Right column: always-mounted chat panel. Sibling of MapCanvas
          so wheel events here don't hit the map's pan/zoom handler. */}
      <aside
        style={{
          ...panelStyle,
          position: 'absolute',
          top: 'calc(68px + var(--banner-height, 0px))',
          right: 16,
          bottom: 16,
          width: 300,
          transition: 'top 180ms ease',
        }}
      >
        <ChatPanel />
      </aside>
    </div>
  );
}

const panelStyle: React.CSSProperties = {
  background: 'var(--paper-card)',
  backdropFilter: 'blur(6px)',
  border: '1px solid var(--border)',
  borderRadius: 14,
  boxShadow: '0 4px 18px rgba(60, 60, 67, 0.10)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};
