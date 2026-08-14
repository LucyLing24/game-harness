// Pan + zoom hook extracted from MapCanvas.

import { useEffect, useRef, useState } from 'react';

export interface View {
  tx: number;
  ty: number;
  scale: number;
}

export const CLAMP_SCALE = (s: number) => Math.max(0.2, Math.min(3, s));

export function usePanZoom(ref: React.RefObject<HTMLDivElement | null>) {
  const [view, setView] = useState<View>({ tx: 0, ty: 0, scale: 1 });
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      setView((v) => {
        const scale = CLAMP_SCALE(v.scale * factor);
        const rect = el.getBoundingClientRect();
        const cx = e.clientX - rect.left - rect.width / 2;
        const cy = e.clientY - rect.top - rect.height / 2;
        const k = scale / v.scale;
        return { scale, tx: cx - k * (cx - v.tx), ty: cy - k * (cy - v.ty) };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref]);

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty };
    setDragging(true);
  };
  const onMouseMove = (e: React.MouseEvent) => {
    const d = drag.current;
    if (!d) return;
    setView((v) => ({ ...v, tx: d.tx + (e.clientX - d.x), ty: d.ty + (e.clientY - d.y) }));
  };
  const stop = () => {
    drag.current = null;
    setDragging(false);
  };

  return {
    view,
    setView,
    dragging,
    handlers: { onMouseDown, onMouseMove, onMouseUp: stop, onMouseLeave: stop },
  };
}
