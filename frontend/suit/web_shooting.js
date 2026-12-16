/**
 * web_shooting.js - procedural web strands, splats and hand trails.
 *
 * A strand is anchored to the live wrist position every frame (so it follows
 * the hand), extends along the pointing direction with a natural sag, then
 * dissolves. Triggered by the POINT gesture, the WEB button or the W key.
 */

import { norm } from "./body_alignment.js";

const STRAND_T = { extend: 0.32, hold: 0.35, fade: 0.5 };

export class WebFX {
  constructor(app) {
    this.app = app;
    this.strands = [];
    this.splats = [];
    this._splatSprite = null;
  }

  clear() {
    this.strands.length = 0;
    this.splats.length = 0;
  }

  /* ============================== spawn ============================== */
  spawn(origin, dir) {
    const W = this.app.fxC.width, H = this.app.fxC.height;
    const diag = Math.hypot(W, H);
    const d = dir && (dir.x || dir.y) ? dir : { x: 1, y: -0.15 };
    const len = diag * (0.45 + Math.random() * 0.3);
    const target = { x: origin.x + d.x * len, y: origin.y + d.y * len };
    // clamp target inside the frame with a small margin
    target.x = Math.max(10, Math.min(W - 10, target.x));
    target.y = Math.max(10, Math.min(H - 10, target.y));
    this.strands.push({
      origin: { x: origin.x, y: origin.y },
      target,
      dir: d,
      len: Math.hypot(target.x - origin.x, target.y - origin.y),
      t: 0,
      maxLen: Math.hypot(target.x - origin.x, target.y - origin.y),
      sag: 14 + Math.random() * 18,
      liveWrist: true,
    });
    this._splat(target.x, target.y);
  }

  _splat(x, y) {
    this.splats.push({ x, y, t: 0, rot: Math.random() * Math.PI, size: 26 + Math.random() * 20 });
    if (this.splats.length > 8) this.splats.shift();
  }

  /* ============================== update ============================== */
  update(dt, rig, frame) {
    for (const s of this.strands) {
      s.t += dt;
      // keep the origin glued to the real wrist while extending
      if (s.liveWrist && s.t < STRAND_T.extend + STRAND_T.hold && rig) {
        const wrist = this._wristFor(rig, frame, s);
        if (wrist) { s.origin.x = wrist.x; s.origin.y = wrist.y; }
      } else {
        s.liveWrist = false;
      }
    }
    this.strands = this.strands.filter((s) => s.t < STRAND_T.extend + STRAND_T.hold + STRAND_T.fade);
    for (const sp of this.splats) sp.t += dt;
    this.splats = this.splats.filter((sp) => sp.t < 2.2);
  }

  _wristFor(rig, frame, s) {
    if (frame && frame.hands && frame.hands.length) {
      // nearest hand wrist wins (works for both gesture sources)
      let best = null, bestD = 1e12;
      for (const h of frame.hands) {
        if (!h.pts) continue;
        const w = { x: h.pts[0][0] * this.app.fxC.width, y: h.pts[0][1] * this.app.fxC.height };
        const d = Math.hypot(w.x - s.origin.x, w.y - s.origin.y);
        if (d < bestD) { bestD = d; best = w; }
      }
      if (best && bestD < this.app.fxC.width * 0.35) return best;
    }
    const cand = [rig.wristL, rig.wristR].filter(Boolean)
      .sort((a, b) => Math.hypot(a.x - s.origin.x, a.y - s.origin.y) - Math.hypot(b.x - s.origin.x, b.y - s.origin.y));
    return cand[0] || null;
  }

  /* ============================== draw ============================== */
  draw(ctx) {
    ctx.save();
    ctx.lineCap = "round";

    for (const s of this.strands) {
      const tt = s.t;
      let frac;
      if (tt < STRAND_T.extend) frac = easeOut(tt / STRAND_T.extend);
      else if (tt < STRAND_T.extend + STRAND_T.hold) frac = 1;
      else frac = 1 - (tt - STRAND_T.extend - STRAND_T.hold) / STRAND_T.fade;

      const L = s.maxLen * frac;
      const d = norm(s.origin, s.target);
      const end = { x: s.origin.x + d.x * L, y: s.origin.y + d.y * L };
      const mid = { x: (s.origin.x + end.x) / 2, y: (s.origin.y + end.y) / 2 };
      const sag = s.sag * Math.sin(Math.min(1, frac) * Math.PI);
      const ctrl = { x: mid.x - d.y * sag, y: mid.y + d.x * sag };

      const alpha = tt > STRAND_T.extend + STRAND_T.hold
        ? 1 - (tt - STRAND_T.extend - STRAND_T.hold) / STRAND_T.fade : 1;

      // glow underlay
      ctx.globalAlpha = 0.55 * alpha;
      ctx.strokeStyle = "#cfe9ff";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(s.origin.x, s.origin.y);
      ctx.quadraticCurveTo(ctrl.x, ctrl.y, end.x, end.y);
      ctx.stroke();

      // bright core strand
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2.6;
      ctx.stroke();

      // strand barbs (little offshoots)
      ctx.globalAlpha = 0.85 * alpha;
      ctx.lineWidth = 1.4;
      const n = Math.floor(frac * 6);
      for (let i = 1; i <= n; i++) {
        const t = i / (n + 1);
        const bx = q(s.origin.x, ctrl.x, end.x, t);
        const by = q(s.origin.y, ctrl.y, end.y, t);
        const a = Math.atan2(d.y, d.x) + Math.PI + (i % 2 ? 0.6 : -0.6);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(a) * 9, by + Math.sin(a) * 9);
        ctx.stroke();
      }
    }

    // splats
    for (const sp of this.splats) {
      const grow = easeOut(Math.min(1, sp.t / 0.18));
      const fade = sp.t > 1.5 ? Math.max(0, 1 - (sp.t - 1.5) / 0.7) : 1;
      ctx.globalAlpha = 0.8 * fade;
      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate(sp.rot);
      ctx.scale(grow, grow);
      ctx.drawImage(this._splatCanvas(), -sp.size, -sp.size, sp.size * 2, sp.size * 2);
      ctx.restore();
    }
    ctx.restore();
  }

  _splatCanvas() {
    if (this._splatSprite) return this._splatSprite;
    const S = 128, c = document.createElement("canvas");
    c.width = c.height = S;
    const g = c.getContext("2d");
    g.strokeStyle = "rgba(255,255,255,0.95)";
    g.lineWidth = 2;
    const cx = S / 2;
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const r = S * 0.44;
      g.beginPath();
      g.moveTo(cx, cx);
      g.quadraticCurveTo(cx + Math.cos(a) * r * 0.6, cx + Math.sin(a) * r * 0.6 - 6, cx + Math.cos(a) * r, cx + Math.sin(a) * r);
      g.stroke();
    }
    g.lineWidth = 1.3;
    for (let ring = 1; ring <= 3; ring++) {
      g.beginPath();
      for (let i = 0; i <= 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const r = S * 0.44 * (ring / 3.2);
        const x = cx + Math.cos(a) * r, y = cx + Math.sin(a) * r;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }
    this._splatSprite = c;
    return c;
  }
}

function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
function q(a, c, b, t) {
  const mt = 1 - t;
  return mt * mt * a + 2 * mt * t * c + t * t * b;
}
