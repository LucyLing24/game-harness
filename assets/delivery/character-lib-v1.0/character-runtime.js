/*
 * character-runtime.js
 * 6 角色统一运行时 —— 开发直接接入。
 * 动作只有两种：walk（行走）/ blocked（被挡，一次性回弹）。
 * 人物轨迹（x,y 路径）完全由开发代码控制，本运行时只负责按 rig 拼装 + 播动作。
 *
 * 用法：
 *   const eng = new CharacterEngine();
 *   const char = await eng.load('/assets/character/SAG/SAG1/', 'SAG1.rig.json');
 *   char.x = 200; char.y = 400;          // 你的路径代码每帧设置
 *   char.setAction('walk');                // 或 'blocked' / 'idle'
 *   char.facing = 'front';                // 'front' | 'back'
 *   char.faceDir = 1;                    // 1=朝右, -1=朝左（整身镜像）
 *   // 主循环：
 *   char.update(dt);                      // dt 秒
 *   char.draw(ctx);
 */
(function (global) {
  'use strict';

  // ---------- 工具 ----------
  function rel(srcDir, file) {
    return (srcDir + '/' + file).replace(/\\/g, '/').replace(/\/+/g, '/');
  }

  // ---------- 预计算父子肘点（前臂跟随上臂，永不脱开）----------
  function precompute(rig) {
    ['front', 'back', 'side'].forEach(d => {
      const cfg = rig[d]; if (!cfg) return;
      const parts = cfg.parts;
      Object.values(parts).forEach(p => { p._world = null; p._elbowFrac = null; });
      Object.entries(parts).forEach(([name, p]) => {
        if (p.parent && parts[p.parent]) {
          const par = parts[p.parent];
          const cpX = p.x + p.pivot[0] * p.w, cpY = p.y + p.pivot[1] * p.h;
          const ppX = par.x + par.pivot[0] * par.w, ppY = par.y + par.pivot[1] * par.h;
          p._elbowFrac = [
            (cpX - ppX) / par.w + par.pivot[0],
            (cpY - ppY) / par.h + par.pivot[1]
          ];
        }
      });
    });
  }

  // ---------- 动作：附加旋转（度）----------
  // 由 rig 里每个部件的 role 决定（armL/forearmL/armR/forearmR/torso/prop）
  function poseRot(p, t, act, recoil) {
    const s = t;
    const wm = (p.wobbleMul != null) ? p.wobbleMul : 1;
    let base = 0;
    if (act === 'walk') {
      if (/arm|forearm/i.test(p.role || '')) {
        const ph = (/R$/i.test(p.role)) ? Math.PI : 0;
        base = Math.sin(s * 6 + ph) * 16 * wm;
      }
      if (/book|dec|prop/i.test(p.role || '')) base = Math.sin(s * 6 + Math.PI) * 14 * wm;
    }
    // blocked 回弹：在任意动作上叠加衰减抖动
    if (recoil > 0.001) {
      if (/arm|forearm|book|dec|prop/i.test(p.role || '')) base += Math.sin(t * 40) * 10 * recoil * wm;
      else if (p.role === 'torso') base += Math.sin(t * 38) * 6 * recoil * wm;
    }
    return base;
  }
  function globalMotion(act, t, recoil) {
    let bob = 0, sway = 0;
    if (act === 'walk') { bob = -Math.abs(Math.sin(t * 6)) * 5; sway = Math.sin(t * 6) * 4; }
    if (recoil > 0.001) { sway += Math.sin(t * 40) * 6 * recoil; bob += Math.abs(Math.sin(t * 38)) * 3 * recoil; }
    return { bob, sway };
  }

  // ---------- 层级世界坐标 ----------
  function getWorld(parts, name, t, act, recoil, ox, oy) {
    const p = parts[name];
    if (p._world) return p._world;
    let base;
    if (!p.parent) {
      base = { x: ox + p.x + p.pivot[0] * p.w, y: oy + p.y + p.pivot[1] * p.h, rot: (p.baseRot || 0) };
    } else {
      const par = parts[p.parent];
      const pw = getWorld(parts, p.parent, t, act, recoil, ox, oy);
      const ef = p._elbowFrac;
      const lx = (ef[0] - par.pivot[0]) * par.w;
      const ly = (ef[1] - par.pivot[1]) * par.h;
      const r = pw.rot * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
      base = { x: pw.x + lx * c - ly * s, y: pw.y + lx * s + ly * c, rot: (p.baseRot || 0) };
    }
    base.rot = base.rot + poseRot(p, t, act, recoil);
    p._world = base;
    return base;
  }

  // ===================================================================
  class Character {
    constructor(rig, imageMap) {
      this.rig = rig;
      precompute(rig);
      this.imageMap = imageMap;          // { 'SAG/SAG1/SAG1_front_body.png': Image }
      this.direction = rig.front ? 'front' : (rig.back ? 'back' : (rig.side ? 'side' : null));
      this.facing = this.direction || 'front';
      this.faceDir = 1;                  // 1 右, -1 左
      this.action = 'idle';
      this.scale = 1;
      this.x = 0; this.y = 0;
      this._t = 0;                       // 动画相位累加
      this._recoil = 0;                  // blocked 衰减量 0..1
      this._speed = 1;
      this.debug = false;
    }

    setAction(a) { this.action = a; }
    triggerBlocked() { this._recoil = 1; this.action = 'blocked'; }

    update(dt) {
      this._t += dt * this._speed;
      if (this._recoil > 0) {
        this._recoil = Math.max(0, this._recoil - dt / 0.4); // 0.4s 回弹
        if (this._recoil === 0 && this.action === 'blocked') this.action = 'idle';
      }
    }

    _findImage(srcDir, file) {
      const full = rel(srcDir, file).toLowerCase();
      const segs = full.split('/');
      for (let i = 0; i < segs.length; i++) {
        const suf = segs.slice(i).join('/');
        if (this.imageMap[suf]) return this.imageMap[suf];
      }
      return null;
    }

    draw(ctx) {
      const rig = this.rig;
      const dir = rig[this.facing] ? this.facing : this.direction;
      const d = rig[dir]; if (!d) return;
      const parts = d.parts;
      const t = this._t;
      const { bob, sway } = globalMotion(this.action, t, this._recoil);
      const sc = this.scale;
      const ox = this.x + sway, oy = this.y + bob;

      Object.values(parts).forEach(p => p._world = null);

      ctx.save();
      ctx.translate(this.x, this.y);
      if (this.faceDir < 0) ctx.scale(-1, 1);   // 镜像朝左
      ctx.scale(sc, sc);
      ctx.translate(-this.x, -this.y);

      if (this.debug) {
        ctx.strokeStyle = '#ff5566'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(ox - 12, oy); ctx.lineTo(ox + 12, oy);
        ctx.moveTo(ox, oy - 12); ctx.lineTo(ox, oy + 12); ctx.stroke();
      }

      d.order.forEach(name => {
        const p = parts[name]; if (!p) return;
        const img = this._findImage(p.srcDir, p.file);
        if (!img) { if (this.debug) { ctx.strokeStyle = '#ff0'; ctx.strokeRect(ox + p.x, oy + p.y, p.w, p.h); } return; }
        const w = getWorld(parts, name, t, this.action, this._recoil, ox, oy);
        ctx.save();
        ctx.translate(w.x, w.y);
        ctx.rotate(w.rot * Math.PI / 180);
        if (p.flipX) ctx.scale(-1, 1);
        if (p.scale) ctx.scale(p.scale, p.scale);
        ctx.drawImage(img, -p.pivot[0] * p.w, -p.pivot[1] * p.h, p.w, p.h);
        ctx.restore();
        if (this.debug) { ctx.fillStyle = '#33ddff'; ctx.beginPath(); ctx.arc(w.x, w.y, 3, 0, 6.2832); ctx.fill(); }
      });
      ctx.restore();
    }
  }

  // ===================================================================
  class CharacterEngine {
    // baseUrl 以 '/' 结尾的目录；rigFile 为该目录下的 rig json
    async load(baseUrl, rigFile) {
      baseUrl = baseUrl.replace(/\/$/, '');
      const rig = await fetch(baseUrl + '/' + rigFile).then(r => r.json());
      precompute(rig);
      const imageMap = {};
      const need = [];
      ['front', 'back', 'side'].forEach(d => {
        const cfg = rig[d]; if (!cfg) return;
        Object.values(cfg.parts).forEach(p => {
          const key = rel(p.srcDir, p.file).toLowerCase();
          if (!imageMap[key]) {
            imageMap[key] = null;
            need.push(new Promise((res, rej) => {
              const img = new Image();
              img.onload = () => { imageMap[key] = img; res(); };
              img.onerror = rej;
              img.src = baseUrl + '/' + key;
            }));
          }
        });
      });
      await Promise.all(need);
      return new Character(rig, imageMap);
    }
  }

  global.CharacterEngine = CharacterEngine;
  global.Character = Character;
  if (typeof module !== 'undefined' && module.exports) module.exports = { CharacterEngine, Character };
})(typeof window !== 'undefined' ? window : globalThis);
