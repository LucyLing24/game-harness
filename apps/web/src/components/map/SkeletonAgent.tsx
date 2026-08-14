import { useEffect, useRef } from 'react';
import type { AgentStatus } from '@game-harness/shared';

type CharacterHandle = {
  x: number;
  y: number;
  scale: number;
  facing: 'front' | 'back' | 'side';
  faceDir: 1 | -1;
  setAction: (a: 'idle' | 'walk' | 'blocked') => void;
  triggerBlocked: () => void;
  update: (dt: number) => void;
  draw: (ctx: CanvasRenderingContext2D) => void;
};

type EngineCtor = new () => {
  load: (baseUrl: string, rigFile: string) => Promise<CharacterHandle>;
};

declare global {
  interface Window {
    CharacterEngine?: EngineCtor;
  }
}

interface Props {
  rigDir: string;
  rigFile: string;
  factionScale: number;
  status: AgentStatus;
}

const CANVAS_W = 96;
const CANVAS_H = 120;
const FOOT_Y = 112;

export function SkeletonAgent({ rigDir, rigFile, factionScale, status }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const charRef = useRef<CharacterHandle | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number>(0);
  const statusRef = useRef<AgentStatus>(status);

  useEffect(() => {
    statusRef.current = status;
    const char = charRef.current;
    if (!char) return;
    if (status === 'executing') char.setAction('walk');
    else if (status === 'blocked') char.triggerBlocked();
    else char.setAction('idle');
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const Engine = window.CharacterEngine;
    if (!Engine) {
      console.warn('CharacterEngine 未加载 - 检查 /character-lib/character-runtime.js');
      return;
    }
    const engine = new Engine();

    engine.load(rigDir, rigFile).then((char) => {
      if (cancelled) return;
      char.x = CANVAS_W / 2;
      char.y = FOOT_Y;
      char.scale = factionScale * (72 / 536);
      char.facing = 'front';
      char.faceDir = 1;
      const initial = statusRef.current;
      if (initial === 'executing') char.setAction('walk');
      else if (initial === 'blocked') char.triggerBlocked();
      else char.setAction('idle');
      charRef.current = char;

      const tick = (ts: number) => {
        if (cancelled) return;
        const last = lastTsRef.current || ts;
        const dt = Math.min(0.05, (ts - last) / 1000);
        lastTsRef.current = ts;
        char.update(dt);
        ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
        char.draw(ctx);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    });

    return () => {
      cancelled = true;
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      charRef.current = null;
      lastTsRef.current = 0;
    };
  }, [rigDir, rigFile, factionScale]);

  return (
    <canvas
      ref={canvasRef}
      width={CANVAS_W}
      height={CANVAS_H}
      style={{ display: 'block', imageRendering: 'pixelated' }}
    />
  );
}
