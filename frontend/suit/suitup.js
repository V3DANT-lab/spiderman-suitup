/**
 * suitup.js - the cinematic suit-up controller + landmark-aligned suit renderer.
 *
 * Owns:
 *  - the 4-stage transformation state machine (IDLE -> NANOTECH -> ASSEMBLY -> SUITED)
 *  - per-part assembly progress (GSAP tweens) with the exact sequence:
 *    gloves -> arms -> chest -> emblem -> legs -> boots -> shoulders/neck -> mask
 *  - the 2D suit renderer: red/blue body overlays drawn every frame from the
 *    smoothed body rig (never a static PNG).
 */

import { lerpPt, norm, perp } from "./body_alignment.js";

const RED = "#d4202e";
const RED_DARK = "#8f0f1c";
const RED_LIGHT = "#f2414f";
const BLUE = "#2456d8";
const BLUE_DARK = "#12286e";
const BLUE_LIGHT = "#3f74ff";
const WEB_LINE = "rgba(58, 4, 10, 0.85)";
const RED_HI = "rgba(255, 196, 205, 0.30)";
const RED_LO = "rgba(64, 0, 10, 0.30)";
const BLUE_HI = "rgba(172, 202, 255, 0.28)";
const BLUE_LO = "rgba(5, 14, 66, 0.32)";

export class SuitController {
  constructor(app) {
    this.app = app;
    this.stage = 0;
    this.parts = {
      gloves: 0, armL: 0, armR: 0, chest: 0, emblem: 0,
      legL: 0, legR: 0, boots: 0, shoulders: 0, neck: 0,
      mask: 0, webs: 0, lenses: 0,
    };
    this.overall = 0;
    this._timeline = null;
    this._emblem = null;     // prerendered glowing emblem
    this._time = 0;
  }

  bind(energy, particles, sfx) {
    this.energy = energy;
    this.particles = particles;
    this.sfx = sfx;
  }

  get suitQuality() { return this.app.suitQuality; }

  /* =========================== state machine =========================== */
  activate() {
    if (this.stage !== 0 || this._timeline) return;
    const app = this.app;
    app.stage = 1;

    this._timeline = gsap.timeline({
      onComplete: () => {
        this.stage = 3;
        app.stage = 3;
        app.toast("SUIT ONLINE", "ok", 2000);
        app.distortPulse();
        app.flash(0.5, 320);
        this.energy.wave(app.suitC.width / 2, app.suitC.height / 2, 1.4);
        this.sfx.complete();
        this._timeline = null;
      },
    });

    // ---- stage 1: nanotech activation (0 - 4.2s) ----
    this.stage = 1;
    app.setBgDim(0.8);
    this.particles.setMode("converge");
    this.energy.setStage(1);
    this.sfx.nanotech();
    app.distortPulse();

    this._timeline.call(() => {
      app.toast("NANOTECH ACTIVATED", "warn", 1800);
    }, null, 0.2);

    // ---- stage 2: assembly (4.2s - 9.8s) ----
    this._timeline.call(() => {
      this.stage = 2;
      app.stage = 2;
      this.energy.setStage(2);
      this.particles.setMode("assemble");
      this.sfx.assemble();
    }, null, 4.2);

    const P = this.parts;
    const tw = (prop, at, dur) =>
      this._timeline.to(P, { [prop]: 1, duration: dur, ease: "power2.inOut" }, at);

    tw("gloves", 4.25, 0.6);                       // 1. gloves
    tw("armL", 4.7, 0.75);                         // 2. arms
    tw("armR", 4.9, 0.75);
    tw("chest", 5.4, 0.85);                        // 3. chest armor
    tw("emblem", 6.2, 0.5);                        // 4. spider emblem
    this._timeline.call(() => {
      this.sfx.stamp();
      this.app.flash(0.28, 200);
    }, null, 6.7);
    tw("legL", 6.4, 0.8);                          // 5. legs
    tw("legR", 6.5, 0.8);
    tw("boots", 7.1, 0.6);                         // boots
    tw("shoulders", 7.4, 0.55);                    // 6. shoulders
    tw("neck", 7.5, 0.55);
    tw("mask", 7.8, 0.95);                         // 7. mask spreads
    tw("webs", 8.35, 0.7);                         // web lines draw in
    tw("lenses", 9.0, 0.55);                       // eyes activate (elastic pop)
    this._timeline.call(() => {
      this.app.mask.lensFlash(this._time);
      this.sfx.eyes();
      this.app.flash(0.55, 260);
      this.energy.wave(this.app.suitC.width / 2, this.app.suitC.height / 3, 0.8);
    }, null, 9.35);

    // ---- finishing wave (9.8s) ----
    this._timeline.call(() => {
      this.energy.wave(app.suitC.width / 2, app.suitC.height / 2, 1.1);
    }, null, 9.8);
  }

  reset() {
    if (this._timeline) { this._timeline.kill(); this._timeline = null; }
    for (const k of Object.keys(this.parts)) this.parts[k] = 0;
    this.stage = 0;
    this.app.stage = 0;
    this.app.setBgDim(0);
    this.particles.setMode("idle");
    this.energy.setStage(0);
  }

  update(dt, t) {
    this._time = t;
    const P = this.parts;
    const w = 0.12 * P.gloves + 0.16 * P.armL + 0.16 * P.armR + 0.2 * P.chest +
      0.1 * P.emblem + 0.1 * P.legL + 0.1 * P.legR + 0.05 * P.boots +
      0.04 * P.shoulders + 0.04 * P.neck + 0.16 * P.mask + 0.1 * P.lenses;
    this.overall = Math.min(1, w);
  }

  /* ============================== renderer ============================== */
  draw(ctx, rig, frame, t, ghost) {
    ctx.save();
    if (ghost) ctx.globalAlpha = 0.38;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    this._torso(ctx, rig, t);
    this._arm(ctx, rig, "L", rig.shoulderL, rig.elbowL, rig.wristL, this.parts.armL, t);
    this._arm(ctx, rig, "R", rig.shoulderR, rig.elbowR, rig.wristR, this.parts.armR, t);
    this._leg(ctx, rig, "L", rig.hipL, rig.kneeL, rig.ankleL, rig.footL, this.parts.legL, t);
    this._leg(ctx, rig, "R", rig.hipR, rig.kneeR, rig.ankleR, rig.footR, this.parts.legR, t);
    this._boots(ctx, rig, this.parts.boots);
    this._shoulders(ctx, rig, this.parts.shoulders, t);
    this._neck(ctx, rig, this.parts.neck);
    this._gloves(ctx, rig, frame, this.parts.gloves, t);
    this._emblemDraw(ctx, rig, this.parts.emblem, t);
    this.app.mask.draw(ctx, rig, frame ? frame.face : null, this.parts, t);

    ctx.restore();
  }

  /* ------------------------------- torso ------------------------------- */
  _torsoQuad(rig) {
    const { shoulderL, shoulderR, hipL, hipR } = rig;
    if (!shoulderL || !shoulderR || !hipL || !hipR) return null;
    if (shoulderL.vis < 0.2 || shoulderR.vis < 0.2) return null;
    const hipOk = hipL.vis > 0.2 && hipR.vis > 0.2;
    const w = rig.unit * 0.22;   // torso padding beyond the joints
    if (!hipOk) {
      // hips out of frame: extend torso downward by torso height estimate
      const d = norm(shoulderL, shoulderR);
      const down = { x: -d.y, y: d.x };
      const H = rig.torsoH || rig.unit * 1.5;
      const ext = (p) => ({ x: p.x + down.x * H * (p === shoulderL ? 0.1 : -0.1), y: p.y + H, vis: p.vis });
      return { a: shoulderL, b: shoulderR, c: ext(shoulderR), d: ext(shoulderL), pad: w, partial: true };
    }
    return { a: shoulderL, b: shoulderR, c: hipR, d: hipL, pad: w, partial: false };
  }

  _torso(ctx, rig, t) {
    const q = this._torsoQuad(rig);
    if (!q || this.parts.chest <= 0.01) return;
    const p = this.parts.chest;
    const { a, b, c, d } = q;

    ctx.save();
    this._quadPath(ctx, a, b, c, d, q.pad, q.pad * 0.85);
    ctx.clip();

    // red chest section spreads from the shoulders downward
    const chestBottom = lerpPt({ x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) },
      { x: (c.x + d.x) / 2, y: Math.max(c.y, d.y) }, Math.min(1, p * 1.35));
    const qx0 = Math.min(a.x, b.x, c.x, d.x) - rig.unit * 1.2;
    const qx1 = Math.max(a.x, b.x, c.x, d.x) + rig.unit * 1.2;
    const qyTop = Math.min(a.y, b.y) - rig.unit * 0.5;
    const qyBot = Math.max(c.y, d.y) + rig.unit * 0.6;
    ctx.beginPath();
    ctx.rect(qx0, qyTop, qx1 - qx0, (chestBottom.y - Math.min(a.y, b.y)) + rig.unit * 0.6);
    const redGrad = ctx.createLinearGradient(0, qyTop, 0, chestBottom.y);
    redGrad.addColorStop(0, "#ff5a66");
    redGrad.addColorStop(0.45, RED_LIGHT);
    redGrad.addColorStop(1, RED);
    ctx.fillStyle = redGrad;
    ctx.fill();

    // pectoral shading - two soft arcs under the shoulder line
    if (p > 0.5) {
      const pk = Math.min(1, (p - 0.5) / 0.5);
      const topY = Math.min(a.y, b.y) + rig.unit * 0.34;
      ctx.save();
      ctx.globalAlpha *= 0.5 * pk;
      ctx.strokeStyle = "rgba(80, 2, 12, 0.8)";
      ctx.lineWidth = Math.max(1.2, rig.unit * 0.02);
      ctx.lineCap = "round";
      for (const sgn of [-1, 1]) {
        const px = (a.x + b.x) / 2 + sgn * rig.unit * 0.17;
        ctx.beginPath();
        ctx.moveTo(px - sgn * rig.unit * 0.13, topY - rig.unit * 0.02);
        ctx.quadraticCurveTo(px, topY + rig.unit * 0.2, px + sgn * rig.unit * 0.13, topY - rig.unit * 0.02);
        ctx.stroke();
      }
      ctx.restore();
    }

    // blue abdomen rises from the hips once the chest is mostly done
    if (p > 0.55) {
      const bp = Math.min(1, (p - 0.55) / 0.45);
      const topY = lerpPt(chestBottom, { x: chestBottom.x, y: Math.max(c.y, d.y) }, 1 - bp).y;
      ctx.beginPath();
      ctx.rect(Math.min(a.x, c.x) - rig.unit, topY, rig.unit * 4, Math.max(c.y, d.y) - topY + rig.unit);
      const blueGrad = ctx.createLinearGradient(0, topY, 0, qyBot);
      blueGrad.addColorStop(0, BLUE_LIGHT);
      blueGrad.addColorStop(0.4, BLUE);
      blueGrad.addColorStop(1, BLUE_DARK);
      ctx.fillStyle = blueGrad;
      ctx.fill();

      // red/blue boundary seam
      ctx.strokeStyle = "rgba(52, 0, 10, 0.6)";
      ctx.lineWidth = Math.max(1.2, rig.unit * 0.022);
      ctx.beginPath();
      ctx.moveTo(qx0 + rig.unit * 0.4, topY);
      ctx.quadraticCurveTo((qx0 + qx1) / 2, topY + rig.unit * 0.07, qx1 - rig.unit * 0.4, topY);
      ctx.stroke();

      // abdomen webbing - sagging horizontal lines (medium/high quality)
      if (this.suitQuality !== "low" && bp > 0.5) {
        const wk = Math.min(1, (bp - 0.5) / 0.5);
        ctx.save();
        ctx.globalAlpha *= 0.75 * wk;
        ctx.strokeStyle = WEB_LINE;
        ctx.lineWidth = Math.max(0.8, rig.unit * 0.014);
        const midX = (qx0 + qx1) / 2;
        for (let i = 1; i <= 3; i++) {
          const yy = topY + (qyBot - topY) * (i / 4);
          ctx.beginPath();
          ctx.moveTo(qx0 + rig.unit * 0.5, yy);
          ctx.quadraticCurveTo(midX, yy + rig.unit * 0.05, qx1 - rig.unit * 0.5, yy);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // center sternum seam
    if (p > 0.4) {
      ctx.save();
      ctx.globalAlpha *= 0.5 * Math.min(1, (p - 0.4) / 0.4);
      ctx.strokeStyle = "rgba(60, 0, 12, 0.5)";
      ctx.lineWidth = Math.max(0.8, rig.unit * 0.016);
      const midX = (a.x + b.x + c.x + d.x) / 4;
      ctx.beginPath();
      ctx.moveTo(midX, Math.min(a.y, b.y) + rig.unit * 0.15);
      ctx.lineTo(midX + (rig.shMid ? rig.shMid.x - midX : 0) * 0.3,
        Math.max(c.y, d.y) - rig.unit * 0.2);
      ctx.stroke();
      ctx.restore();
    }

    // chest webbing (medium/high suit quality)
    if (this.suitQuality !== "low" && p > 0.35) {
      this._chestWeb(ctx, rig, Math.min(1, (p - 0.35) / 0.5));
    }
    ctx.restore();

    // nanotech assembly edge glow
    if (p < 0.995) {
      ctx.beginPath();
      ctx.moveTo(a.x, chestBottom.y);
      ctx.lineTo(b.x, chestBottom.y);
      ctx.strokeStyle = "rgba(255, 120, 130, 0.95)";
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  _outward(a, b, cx, cy) {
    // unit normal of edge a->b pointing AWAY from the quad centroid
    const ux = b.x - a.x, uy = b.y - a.y;
    const l = Math.hypot(ux, uy) || 1;
    let nx = -uy / l, ny = ux / l;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if ((cx - mx) * nx + (cy - my) * ny > 0) { nx = -nx; ny = -ny; }
    return { x: nx, y: ny };
  }

  _quadPath(ctx, a, b, c, d, padTop, padBottom) {
    // expand the shoulder/hip quad outward by per-edge normals
    const cx = (a.x + b.x + c.x + d.x) / 4;
    const cy = (a.y + b.y + c.y + d.y) / 4;
    const nAB = this._outward(a, b, cx, cy);
    const nBC = this._outward(b, c, cx, cy);
    const nCD = this._outward(c, d, cx, cy);
    const nDA = this._outward(d, a, cx, cy);
    const corner = (p, n1, n2, pad) => ({
      x: p.x + ((n1.x + n2.x) / 2) * pad,
      y: p.y + ((n1.y + n2.y) / 2) * pad,
    });
    const A = corner(a, nDA, nAB, padTop);
    const B = corner(b, nAB, nBC, padTop);
    const C = corner(c, nBC, nCD, padBottom);
    const D = corner(d, nCD, nDA, padBottom);
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.lineTo(C.x, C.y);
    ctx.lineTo(D.x, D.y);
    ctx.closePath();
  }

  _chestWeb(ctx, rig, progress) {
    const { shoulderL, shoulderR, hipL, hipR } = rig;
    const shMidX = (shoulderL.x + shoulderR.x) / 2;
    const shMidY = (shoulderL.y + shoulderR.y) / 2;
    const hipMidX = (hipL.x + hipR.x) / 2, hipMidY = (hipL.y + hipR.y) / 2;
    const unit = rig.unit;
    // affine map: unit torso space -> canvas
    ctx.save();
    ctx.translate(shMidX, shMidY);
    const ax = (shoulderR.x - shoulderL.x) / unit;
    const ay = (shoulderR.y - shoulderL.y) / unit;
    const cx = (hipMidX - shMidX) / (rig.torsoH || unit);
    const cy = (hipMidY - shMidY) / (rig.torsoH || unit);
    ctx.transform(ax, ay, cx, cy, 0, 0);
    ctx.scale(unit / 200, unit / 200);

    ctx.strokeStyle = WEB_LINE;
    ctx.lineWidth = 320 / unit;
    ctx.beginPath();
    const cxw = 0, cyw = -4;
    const spokes = 9;
    for (let i = 0; i < spokes; i++) {
      const ang = Math.PI * (0.12 + (i / (spokes - 1)) * 0.76);   // fan downward
      ctx.moveTo(cxw, cyw);
      ctx.lineTo(cxw + Math.cos(ang) * 118, cyw + Math.sin(ang) * 118);
    }
    ctx.stroke();

    // fine secondary spokes (half-offset) -> diamond mesh between the mains
    ctx.save();
    ctx.globalAlpha *= 0.5;
    ctx.lineWidth = 200 / unit;
    ctx.beginPath();
    for (let i = 0; i < spokes - 1; i++) {
      const ang = Math.PI * (0.12 + ((i + 0.5) / (spokes - 1)) * 0.76);
      ctx.moveTo(cxw + Math.cos(ang) * 22, cyw + Math.sin(ang) * 22);
      ctx.lineTo(cxw + Math.cos(ang) * 108, cyw + Math.sin(ang) * 108);
    }
    // center medallion ring the emblem sits inside
    ctx.moveTo(cxw + 15, cyw);
    ctx.arc(cxw, cyw, 15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    for (let ring = 1; ring <= 4; ring++) {
      if (ring / 5 > progress) break;
      const rr = 30 + ring * 22;
      ctx.beginPath();
      for (let i = 0; i < spokes - 1; i++) {
        const a0 = Math.PI * (0.12 + (i / (spokes - 1)) * 0.76);
        const a1 = Math.PI * (0.12 + ((i + 1) / (spokes - 1)) * 0.76);
        ctx.moveTo(cxw + Math.cos(a0) * rr, cyw + Math.sin(a0) * rr);
        ctx.quadraticCurveTo(
          cxw + Math.cos((a0 + a1) / 2) * (rr + 7), cyw + Math.sin((a0 + a1) / 2) * (rr + 7),
          cxw + Math.cos(a1) * rr, cyw + Math.sin(a1) * rr);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /* ------------------------------- limbs ------------------------------- */
  _capsule(ctx, A, B, w1, w2, fill) {
    const d = norm(A, B), p = perp(d);
    ctx.beginPath();
    ctx.moveTo(A.x + p.x * w1, A.y + p.y * w1);
    ctx.lineTo(B.x + p.x * w2, B.y + p.y * w2);
    ctx.arc(B.x, B.y, w2, Math.atan2(p.y, p.x), Math.atan2(-p.y, -p.x), false);
    ctx.lineTo(A.x - p.x * w1, A.y - p.y * w1);
    ctx.arc(A.x, A.y, w1, Math.atan2(-p.y, -p.x), Math.atan2(p.y, p.x), false);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  /**
   * Capsule with cheap cylindrical shading: a narrow highlight capsule
   * offset toward the light (upper-left) and a shadow capsule offset the
   * other way. Reads as rounded armor instead of a flat stroke.
   */
  _shadedCapsule(ctx, A, B, w1, w2, fill, hi, lo, alpha) {
    this._capsule(ctx, A, B, w1, w2, fill);
    const s = Math.max(w1, w2);
    const ox = s * 0.30, oy = s * 0.30;
    ctx.save();
    ctx.globalAlpha *= alpha;
    this._capsule(ctx, { x: A.x - ox, y: A.y - oy }, { x: B.x - ox, y: B.y - oy },
      w1 * 0.62, w2 * 0.62, hi);
    this._capsule(ctx, { x: A.x + ox, y: A.y + oy }, { x: B.x + ox, y: B.y + oy },
      w1 * 0.58, w2 * 0.58, lo);
    ctx.restore();
  }

  _arm(ctx, rig, side, shoulder, elbow, wrist, progress, t) {
    if (!shoulder || !elbow || !wrist || progress <= 0.01) return;
    if (shoulder.vis < 0.25 || elbow.vis < 0.25) return;
    const w = rig.limbW;
    const shade = side === "R" ? 0.82 : 1.0;   // depth shading
    const red = side === "R" ? "#b91a29" : RED;
    const segs = [[shoulder, elbow], [elbow, wrist]];
    let drawn = 0;
    for (let i = 0; i < segs.length; i++) {
      const [A, B] = segs[i];
      if (B.vis < 0.25) break;
      const segP = Math.max(0, Math.min(1, progress * segs.length - i));
      if (segP <= 0) break;
      const tip = lerpPt(A, B, segP);
      this._shadedCapsule(ctx, A, tip,
        w * (i === 0 ? 1.05 : 0.85), w * (i === 0 ? 0.9 : 0.75),
        red, RED_HI, RED_LO, shade);
      if (segP >= 1 && i === 0) {
        // close the joint gap at the elbow + armor seam ring
        ctx.beginPath();
        ctx.arc(elbow.x, elbow.y, w * 0.92, 0, Math.PI * 2);
        ctx.fillStyle = red;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(elbow.x, elbow.y, w * 1.02, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(56, 0, 10, 0.55)";
        ctx.lineWidth = Math.max(1, w * 0.16);
        ctx.stroke();
      }
      // assemble front glow
      if (segP < 1 && progress < 1) {
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, w * 0.8, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255, 90, 105, 0.85)";
        ctx.fill();
      }
      drawn++;
      // forearm webbing ticks
      if (i === 1 && this.suitQuality !== "low" && segP > 0.6) {
        this._webTicks(ctx, A, B, w, segP, shade);
      }
    }
    // shoulder joint cap
    if (progress > 0.15) {
      ctx.save();
      ctx.globalAlpha *= 0.55;
      ctx.beginPath();
      ctx.arc(shoulder.x, shoulder.y, w * 1.05, 0, Math.PI * 2);
      ctx.fillStyle = RED_DARK;
      ctx.fill();
      ctx.restore();
    }
  }

  _webTicks(ctx, A, B, w, segP, shade) {
    const d = norm(A, B), p = perp(d);
    const L = Math.hypot(B.x - A.x, B.y - A.y);
    ctx.strokeStyle = WEB_LINE;
    ctx.lineWidth = Math.max(1, w * 0.12);
    const n = 3;
    for (let i = 1; i <= n; i++) {
      const t = (i / (n + 0.4)) * segP;
      if (t <= 0 || t >= 1) continue;
      const px = A.x + d.x * L * t, py = A.y + d.y * L * t;
      ctx.beginPath();
      ctx.moveTo(px - p.x * w * 0.55, py - p.y * w * 0.55);
      ctx.quadraticCurveTo(px + d.x * w * 0.18, py + d.y * w * 0.18,
        px + p.x * w * 0.55, py + p.y * w * 0.55);
      ctx.stroke();
    }
  }

  _leg(ctx, rig, side, hip, knee, ankle, foot, progress, t) {
    if (!hip || !knee || progress <= 0.01) return;
    if (hip.vis < 0.25 || knee.vis < 0.25) return;
    const w = rig.legW;
    const blue = side === "R" ? "#1d46b8" : BLUE;
    const segs = [[hip, knee], [knee, ankle || lerpPt(knee, foot || knee, 1.25)]];
    for (let i = 0; i < segs.length; i++) {
      const [A, B] = segs[i];
      if (!B || B.vis < 0.25) break;
      const segP = Math.max(0, Math.min(1, progress * segs.length - i));
      if (segP <= 0) break;
      const tip = lerpPt(A, B, segP);
      this._shadedCapsule(ctx, A, tip, w * (i === 0 ? 1.0 : 0.8), w * (i === 0 ? 0.85 : 0.7),
        blue, BLUE_HI, BLUE_LO, 1);
      if (segP >= 1 && i === 0) {
        // close the joint gap at the knee + seam ring
        ctx.beginPath();
        ctx.arc(knee.x, knee.y, w * 0.85, 0, Math.PI * 2);
        ctx.fillStyle = blue;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(knee.x, knee.y, w * 0.95, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(6, 14, 60, 0.55)";
        ctx.lineWidth = Math.max(1, w * 0.15);
        ctx.stroke();
      }
      if (segP < 1 && progress < 1) {
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, w * 0.75, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(110, 150, 255, 0.9)";
        ctx.fill();
      }
    }
    // blue thigh highlight
    if (progress > 0.4) {
      ctx.save();
      ctx.globalAlpha *= 0.5;
      ctx.beginPath();
      ctx.arc(hip.x, hip.y, w * 0.95, 0, Math.PI * 2);
      ctx.fillStyle = BLUE_DARK;
      ctx.fill();
      ctx.restore();
    }
  }

  _boots(ctx, rig, progress) {
    if (progress <= 0.05) return;
    const pairs = [[rig.ankleL, rig.footL], [rig.ankleR, rig.footR]];
    for (const [ankle, foot] of pairs) {
      if (!ankle || ankle.vis < 0.25) continue;
      let dir;
      if (foot && foot.vis > 0.25 && Math.hypot(foot.x - ankle.x, foot.y - ankle.y) > rig.legW * 0.4) {
        dir = norm(ankle, foot);
      } else {
        dir = { x: 0.2, y: 0.9 };
      }
      const L = rig.legW * 2.1;
      const toe = { x: ankle.x + dir.x * L, y: ankle.y + dir.y * L };
      this._shadedCapsule(ctx, ankle, toe, rig.legW * 0.72, rig.legW * 0.6,
        progress > 0.6 ? RED : "#a81624", RED_HI, RED_LO, 0.95);
      // darker toe cap = boot tip
      ctx.beginPath();
      ctx.arc(toe.x, toe.y, rig.legW * 0.5, 0, Math.PI * 2);
      ctx.fillStyle = RED_DARK;
      ctx.fill();
      // sole: thin dark capsule along the bottom edge of the boot
      const sox = dir.x * rig.legW * 0.2, soy = rig.legW * 0.48;
      this._capsule(ctx,
        { x: ankle.x + sox, y: ankle.y + soy },
        { x: toe.x + sox * 0.6, y: toe.y + soy * 0.6 },
        rig.legW * 0.34, rig.legW * 0.26, "#5e0a14");
      // ankle cuff ring
      if (progress > 0.5) {
        ctx.beginPath();
        ctx.arc(ankle.x, ankle.y, rig.legW * 0.95, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(60, 0, 10, 0.6)";
        ctx.lineWidth = Math.max(1, rig.legW * 0.14);
        ctx.stroke();
      }
    }
  }

  _shoulders(ctx, rig, progress, t) {
    if (progress <= 0.05) return;
    for (const [s, other] of [[rig.shoulderL, rig.shoulderR], [rig.shoulderR, rig.shoulderL]]) {
      if (!s || s.vis < 0.25) continue;
      const r = rig.limbW * 1.5 * progress;
      const g = ctx.createRadialGradient(s.x - r * 0.3, s.y - r * 0.3, r * 0.2, s.x, s.y, r);
      g.addColorStop(0, RED_LIGHT);
      g.addColorStop(1, RED_DARK);
      ctx.beginPath();
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // outer armor rim
      ctx.strokeStyle = "rgba(48, 0, 10, 0.5)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(s.x, s.y, r * 1.14, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  _neck(ctx, rig, progress) {
    if (progress <= 0.05 || !rig.shMid) return;
    const head = rig.nose || rig.shMid;
    const base = rig.shMid;
    const top = lerpPt(base, head, 0.45);
    this._capsule(ctx, base, top, rig.limbW * 0.8, rig.limbW * 0.95, RED_DARK);
  }

  /* ------------------------------- gloves ------------------------------- */
  _gloves(ctx, rig, frame, progress, t) {
    if (progress <= 0.05) return;
    const sides = [["L", rig.wristL, "L"], ["R", rig.wristR, "R"]];
    for (const [side, wrist] of sides) {
      if (!wrist || wrist.vis < 0.25) continue;
      const hand = frame && frame.hands
        ? frame.hands.find((h) => h.side === side)
        : null;
      const r = rig.handR * (0.8 + 0.2 * progress);
      if (hand && hand.pts && hand.pts.length >= 21) {
        const pts = hand.pts.map((p) => ({ x: p[0] * ctx.canvas.width, y: p[1] * ctx.canvas.height }));
        const palm = pts[0];
        // palm blob
        ctx.beginPath();
        ctx.arc(palm.x, palm.y, r, 0, Math.PI * 2);
        ctx.fillStyle = RED;
        ctx.fill();
        // articulated finger capsules along the real landmark chains
        const chains = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12],
          [13, 14, 15, 16], [17, 18, 19, 20]];
        for (const ch of chains) {
          const q = ch.map((i) => pts[i]);
          if (q.some((p) => !p)) continue;
          // start slightly inside the palm so fingers merge into the glove
          const s = { x: palm.x + (q[0].x - palm.x) * 0.3, y: palm.y + (q[0].y - palm.y) * 0.3 };
          this._capsule(ctx, s, q[1], r * 0.36, r * 0.32, RED);
          this._capsule(ctx, q[1], q[2], r * 0.32, r * 0.27, RED);
          this._capsule(ctx, q[2], q[3], r * 0.27, r * 0.21, RED_DARK);
        }
        // knuckle shading dots
        ctx.fillStyle = "rgba(70, 0, 10, 0.35)";
        for (const i of [5, 9, 13, 17]) {
          if (!pts[i]) continue;
          ctx.beginPath();
          ctx.arc(pts[i].x, pts[i].y, r * 0.14, 0, Math.PI * 2);
          ctx.fill();
        }
        // wrist band
        ctx.save();
        ctx.strokeStyle = RED_DARK;
        ctx.lineWidth = r * 0.3;
        ctx.globalAlpha *= 0.5;
        ctx.beginPath();
        ctx.arc(palm.x, palm.y, r * 1.05, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else {
        // no hand tracking: mitten from forearm direction
        const elbow = side === "L" ? rig.elbowL : rig.elbowR;
        const d = elbow ? norm(elbow, wrist) : { x: 0, y: 1 };
        const tip = { x: wrist.x + d.x * r * 1.5, y: wrist.y + d.y * r * 1.5 };
        this._capsule(ctx, wrist, tip, r * 1.05, r * 0.7, RED);
        ctx.beginPath();
        ctx.arc(wrist.x, wrist.y, r, 0, Math.PI * 2);
        ctx.fillStyle = RED;
        ctx.fill();
      }
    }
  }

  /* ------------------------------- emblem ------------------------------- */
  _emblemSprite() {
    if (this._emblem) return this._emblem;
    const S = 256;
    const c = document.createElement("canvas");
    c.width = c.height = S;
    const g = c.getContext("2d");
    // glow disc
    const rg = g.createRadialGradient(S / 2, S / 2, 10, S / 2, S / 2, S / 2);
    rg.addColorStop(0, "rgba(255, 60, 75, 0.95)");
    rg.addColorStop(0.55, "rgba(220, 30, 45, 0.55)");
    rg.addColorStop(1, "rgba(220, 30, 45, 0)");
    g.fillStyle = rg;
    g.fillRect(0, 0, S, S);
    // spider
    g.fillStyle = "#0b0b10";
    g.strokeStyle = "#0b0b10";
    g.lineWidth = 7;
    g.lineCap = "round";
    const cx = S / 2, cy = S / 2;
    // abdomen + head
    g.beginPath();
    g.ellipse(cx, cy + 14, 16, 26, 0, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.ellipse(cx, cy - 16, 11, 13, 0, 0, Math.PI * 2);
    g.fill();
    // legs (4 per side, long spider style) - [startY, ctrlX, ctrlY, endX, endY]
    const legs = [
      [-28, -52, -44, -74, -30],
      [-10, -58, -14, -80, -2],
      [12, -46, 34, -68, 52],
      [30, -34, 54, -52, 68],
    ];
    for (const seg of legs) {
      for (const side of [-1, 1]) {
        g.beginPath();
        g.moveTo(cx + side * 10, cy + seg[0]);
        g.quadraticCurveTo(cx + side * seg[1], cy + seg[2], cx + side * seg[3], cy + seg[4]);
        g.stroke();
      }
    }
    this._emblem = c;
    return c;
  }

  _emblemDraw(ctx, rig, progress, t) {
    if (progress <= 0.03 || !rig.chestUpper) return;
    const sprite = this._emblemSprite();
    const size = rig.unit * 1.05 * (0.75 + 0.25 * progress);
    const pulse = progress >= 1 ? 1 + Math.sin(t * 2.6) * 0.02 : 1;
    const alpha = 0.75 + 0.25 * Math.sin(t * 3.1);
    ctx.save();
    ctx.globalAlpha = (ctx.globalAlpha || 1) * Math.min(1, progress * 1.6) * alpha;
    ctx.translate(rig.chestUpper.x, rig.chestUpper.y);
    ctx.rotate(Math.sin(t * 0.7) * 0.02);
    ctx.scale(pulse, pulse);
    ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
    ctx.restore();
  }
}
