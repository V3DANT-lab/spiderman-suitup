/**
 * mask.js - Spider-Man mask aligned to the user's face.
 *
 * Primary path  : MediaPipe Face Mesh (468 landmarks streamed by backend).
 * Fallback path : estimated from Pose face landmarks (demo mode, or if the
 *                 Face Mesh model is unavailable) - still looks good.
 *
 * Assembly: red material spreads radially (clip circle), web lines draw in,
 * white eye lenses pop with an elastic scale and blink with the real eyes.
 */

// MediaPipe Face Mesh index groups
const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132,
  93, 234, 127, 162, 21, 54, 103, 67, 109];
const EYE_L = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_R = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
const LID_TOP_L = 159, LID_BOT_L = 145, LID_TOP_R = 386, LID_BOT_R = 374;
const CHEEK_L = 234, CHEEK_R = 454, CHIN = 152, BROW = 10;
const IRIS_L = 468, IRIS_R = 473;

export class MaskRenderer {
  constructor(app) {
    this.app = app;
    this._noise = null;      // fabric noise tile
    this._lensFlash = 0;
  }

  /* ============================== entry ============================== */
  draw(ctx, rig, facePts, parts, t) {
    if (parts.mask <= 0.01 && parts.lenses <= 0.01) return;
    const f = facePts && facePts.length >= 936 ? this._meshMap(facePts) : null;
    const face = f ? this._frameFromMesh(f, rig) : this._frameFromPose(rig);
    if (!face) return;

    const spread = parts.mask;             // 0..1 red material
    const webs = parts.webs;               // 0..1 web lines
    const lenses = parts.lenses;           // 0..1 white lenses

    ctx.save();
    ctx.translate(face.cx, face.cy);
    ctx.rotate(face.roll);
    ctx.scale(face.sx, face.sy);

    // ---- red shell (radial spread via clip circle) ----
    const R = face.r * 1.08;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, face.r * 0.06, R * Math.max(0.001, spread), 0, Math.PI * 2);
    ctx.clip();

    // mask silhouette (slightly larger ellipse than the face)
    ctx.beginPath();
    ctx.ellipse(0, 0, face.r * 1.02, face.r * 1.28, 0, 0, Math.PI * 2);
    const g = ctx.createRadialGradient(-face.r * 0.3, -face.r * 0.4, face.r * 0.2, 0, 0, face.r * 1.4);
    g.addColorStop(0, "#e02635");
    g.addColorStop(0.65, "#c11c2b");
    g.addColorStop(1, "#8f0f1c");
    ctx.fillStyle = g;
    ctx.fill();

    // fabric texture (HIGH quality)
    if (this.app.suitQuality === "high") {
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = this._noisePattern(ctx);
      ctx.fillRect(-face.r * 1.1, -face.r * 1.3, face.r * 2.2, face.r * 2.6);
      ctx.restore();
    }

    // ---- web pattern ----
    if (webs > 0.02) {
      this._drawWeb(ctx, face.r, webs, t);
    }

    // subtle top highlight
    const hg = ctx.createLinearGradient(0, -face.r * 1.2, 0, 0);
    hg.addColorStop(0, "rgba(255,255,255,0.14)");
    hg.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = hg;
    ctx.fillRect(-face.r * 1.1, -face.r * 1.3, face.r * 2.2, face.r * 1.3);
    ctx.restore(); // end clip

    // glowing assembly edge
    if (spread > 0.03 && spread < 0.995) {
      ctx.beginPath();
      ctx.arc(0, face.r * 0.06, R * spread, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255, 90, 110, 0.9)";
      ctx.lineWidth = Math.max(1.5, face.r * 0.05);
      ctx.stroke();
    }

    // ---- eye lenses ----
    if (lenses > 0.02) {
      if (f) {
        this._lensFromMesh(ctx, f, EYE_L, true, lenses, t);
        this._lensFromMesh(ctx, f, EYE_R, false, lenses, t);
      } else {
        this._lensFromPose(ctx, face, true, lenses);
        this._lensFromPose(ctx, face, false, lenses);
      }
    }
    ctx.restore();
  }

  /* ============================== frames ============================== */
  _meshMap(flat) {
    const P = (i) => (i * 2 < flat.length ? { x: flat[i * 2], y: flat[i * 2 + 1] } : null);
    return { P };
  }

  _frameFromMesh(f, rig) {
    const px = (p) => ({ x: p.x * this.app.suitC.width, y: p.y * this.app.suitC.height });
    const brow = px(f.P(BROW)), chin = px(f.P(CHIN));
    const cheekL = px(f.P(CHEEK_L)), cheekR = px(f.P(CHEEK_R));
    const eyeLc = px(f.P(33)), eyeRc = px(f.P(263));

    const cx = (cheekL.x + cheekR.x) / 2;
    const cy = (brow.y + chin.y) / 2;
    const width = Math.max(10, Math.hypot(cheekR.x - cheekL.x, cheekR.y - cheekL.y) * 1.12);
    const height = Math.max(10, Math.hypot(chin.x - brow.x, chin.y - brow.y) * 1.16);
    const r = (width + height * 0.8) / 2;

    // roll from the eye line, yaw from nose symmetry between cheeks
    const roll = Math.atan2(eyeRc.y - eyeLc.y, eyeRc.x - eyeLc.x);
    const nose = px(f.P(1));
    const dl = Math.abs(nose.x - cheekL.x), dr = Math.abs(cheekR.x - nose.x);
    const yaw = Math.max(-0.42, Math.min(0.42, (dr - dl) / (dr + dl + 1e-6)));
    const sx = 1.0 - Math.abs(yaw) * 0.35;
    const sy = 1.0;
    const offX = yaw * width * 0.12;
    return { cx: cx + offX, cy, r, roll, sx, sy, yaw, mesh: f };
  }

  _frameFromPose(rig) {
    if (!rig.nose) return null;
    const earL = rig.earL, earR = rig.earR;
    let width, cx, cy;
    if (earL && earR && earL.vis > 0.3 && earR.vis > 0.3) {
      width = Math.max(14, Math.hypot(earR.x - earL.x, earR.y - earL.y) * 1.25);
      cx = (earL.x + earR.x) / 2;
    } else if (rig.eyeL && rig.eyeR) {
      width = Math.max(14, Math.hypot(rig.eyeR.x - rig.eyeL.x, rig.eyeR.y - rig.eyeL.y) * 2.2);
      cx = (rig.eyeL.x + rig.eyeR.x) / 2;
    } else {
      width = rig.headR * 2.2;
      cx = rig.nose.x;
    }
    cy = rig.nose ? rig.nose.y + width * 0.12 : 100;
    const r = width * 0.52;
    const roll = rig.eyeL && rig.eyeR
      ? Math.atan2(rig.eyeR.y - rig.eyeL.y, rig.eyeR.x - rig.eyeL.x)
      : 0;
    return { cx, cy, r, roll, sx: 1, sy: 1, yaw: 0, mesh: null };
  }

  /* ============================== web ============================== */
  _drawWeb(ctx, r, progress, t) {
    const spokes = 12, rings = 5;
    ctx.save();
    ctx.strokeStyle = "rgba(42, 2, 8, 0.9)";
    ctx.lineWidth = Math.max(1, r * 0.045);
    ctx.lineCap = "round";

    const webCx = 0, webCy = -r * 0.22;   // forehead center
    const maxR = r * 1.35;

    // spokes
    ctx.beginPath();
    for (let i = 0; i < spokes; i++) {
      const ang = (i / spokes) * Math.PI * 2 + 0.13;
      ctx.moveTo(webCx, webCy);
      ctx.lineTo(webCx + Math.cos(ang) * maxR, webCy + Math.sin(ang) * maxR);
    }
    ctx.globalAlpha = Math.min(1, progress * 2);
    ctx.stroke();

    // concentric sagging arcs, revealed progressively
    for (let ring = 1; ring <= rings; ring++) {
      const ringT = ring / rings;
      if (ringT > progress) break;
      const rr = maxR * ringT;
      ctx.beginPath();
      for (let i = 0; i <= spokes; i++) {
        const a0 = (i / spokes) * Math.PI * 2 + 0.13;
        const a1 = ((i + 1) / spokes) * Math.PI * 2 + 0.13;
        const x0 = webCx + Math.cos(a0) * rr, y0 = webCy + Math.sin(a0) * rr;
        const x1 = webCx + Math.cos(a1) * rr, y1 = webCy + Math.sin(a1) * rr;
        const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
        const midA = (a0 + a1) / 2;
        const sag = rr * 0.16;
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(
          webCx + Math.cos(midA) * (rr + sag * Math.sin(ring * 2)),
          webCy + Math.sin(midA) * (rr + sag),
          x1, y1);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  /* ============================== lenses ============================== */

  _lensFromMesh(ctx, f, contour, isLeft, progress, t) {
    const px = (p) => ({ x: p.x * this.app.suitC.width, y: p.y * this.app.suitC.height });
    const pts = contour.map((i) => px(f.P(i)));
    const outer = pts[0];
    const inner = pts[8];
    const top = px(f.P(isLeft ? LID_TOP_L : LID_TOP_R));
    const bottom = px(f.P(isLeft ? LID_BOT_L : LID_BOT_R));

    // expressiveness: real eye openness drives lens height
    const eyeW = Math.hypot(inner.x - outer.x, inner.y - outer.y) || 8;
    let open = Math.max(-0.35, Math.min(1.15, Math.hypot(bottom.x - top.x, bottom.y - top.y) / (eyeW * 0.62) - 0.25));
    open = 0.35 + 0.65 * Math.max(0.06, open);   // squint, never fully closed

    this._paintLens(ctx, outer, inner, top, bottom, eyeW, progress, open, t);
  }

  _lensFromPose(ctx, face, isLeft, progress) {
    // approximate lens placement from the face frame
    const dx = face.r * 0.42;
    const dy = -face.r * 0.12;
    const eyeW = face.r * 0.55;
    const outer = { x: (isLeft ? -1 : 1) * dx - eyeW * 0.42, y: dy };
    const inner = { x: (isLeft ? -1 : 1) * dx + eyeW * 0.5, y: dy + face.r * 0.02 };
    const top = { x: (outer.x + inner.x) / 2, y: dy - face.r * 0.30 };
    const bottom = { x: (outer.x + inner.x) / 2, y: dy + face.r * 0.22 };
    this._paintLens(ctx, outer, inner, top, bottom, eyeW * 1.6, progress, 1, 0);
  }

  _paintLens(ctx, outer, inner, top, bottom, eyeW, progress, open, t) {
    ctx.save();
    // elastic pop
    const p = progress;
    const elastic = p < 1 ? 1 + Math.sin(p * Math.PI) * 0.35 * (1 - p) : 1;
    const cx = (outer.x + inner.x) / 2, cy = (outer.y + inner.y) / 2;
    ctx.translate(cx, cy);
    ctx.scale(1 * elastic, open * elastic);
    ctx.translate(-cx, -cy);

    // teardrop lens: big outer half, tapered inner corner
    const tilt = Math.atan2(inner.y - outer.y, inner.x - outer.x);
    const w = Math.hypot(inner.x - outer.x, inner.y - outer.y) * 1.9;
    const h = Math.max(4, (top.y - bottom.y) * -1.9);
    const hh = Math.abs(h) / 2 + 2;
    ctx.beginPath();
    ctx.ellipse(cx - (outer.x - inner.x) * 0.12, cy - (outer.y - inner.y) * 0.12, w / 2, hh, tilt, 0, Math.PI * 2);

    const g = ctx.createLinearGradient(0, cy - hh, 0, cy + hh);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.72, "#e9f0ff");
    g.addColorStop(1, "#b9c6e0");
    ctx.fillStyle = g;
    ctx.fill();

    // glossy radial sheen, biased toward the upper-outer corner
    const sx = cx - w * 0.16, sy = cy - hh * 0.55;
    const rg = ctx.createRadialGradient(sx, sy, 1, cx, cy, Math.max(w, hh * 2) * 0.75);
    rg.addColorStop(0, "rgba(255,255,255,0.85)");
    rg.addColorStop(0.45, "rgba(255,255,255,0.08)");
    rg.addColorStop(1, "rgba(96, 116, 168, 0.38)");
    ctx.fillStyle = rg;
    ctx.fill();

    // dark upper rim for depth
    ctx.save();
    ctx.clip();
    const rim = ctx.createLinearGradient(0, cy - hh, 0, cy - hh * 0.1);
    rim.addColorStop(0, "rgba(10, 10, 16, 0.4)");
    rim.addColorStop(1, "rgba(10, 10, 16, 0)");
    ctx.fillStyle = rim;
    ctx.fillRect(cx - w, cy - hh - 2, w * 2, hh + 2);
    ctx.restore();

    ctx.strokeStyle = "#0c0c10";
    ctx.lineWidth = Math.max(1.4, eyeW * 0.10);
    ctx.stroke();

    // specular glint arc
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = Math.max(0.8, eyeW * 0.05);
    ctx.beginPath();
    ctx.arc(cx - w * 0.14, cy - hh * 0.4, w * 0.26, Math.PI * 1.05, Math.PI * 1.55);
    ctx.stroke();
    // lens glow right after activation
    if (t - this._lensFlashAt < 0.8) {
      const k = 1 - (t - this._lensFlashAt) / 0.8;
      ctx.strokeStyle = "rgba(180, 220, 255, " + (0.8 * k) + ")";
      ctx.lineWidth = Math.max(2, eyeW * 0.14);
      ctx.beginPath();
      ctx.ellipse(cx - (outer.x - inner.x) * 0.12, cy - (outer.y - inner.y) * 0.12,
        w / 2, hh, tilt, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  lensFlash(t) {
    this._lensFlashAt = t;
  }

  _noisePattern(ctx) {
    if (!this._noise) {
      const c = document.createElement("canvas");
      c.width = c.height = 48;
      const nc = c.getContext("2d");
      const img = nc.createImageData(48, 48);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = 200 + Math.random() * 55;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      nc.putImageData(img, 0, 0);
      this._noise = ctx.createPattern(c, "repeat");
    }
    return this._noise;
  }
}
