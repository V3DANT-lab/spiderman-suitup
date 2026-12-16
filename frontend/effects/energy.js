/**
 * energy.js - energy lines, scanning beams, HUD markers, charge rings,
 * transformation waves and motion trails.
 *
 *  - Limb energy lines: drawn on the fx canvas, tracing the live skeleton
 *    with animated dashes (they are glued to body landmarks).
 *  - Scanning beam + transformation waves: an additive GLSL plane in the same
 *    WebGL scene as the particles (falls back to a 2D gradient band when
 *    WebGL is unavailable).
 *  - HUD markers: corner brackets + chest reticle during nanotech scanning.
 *  - Charge ring: fist charging feedback around the hand.
 */

const BEAM_VERT = `
precision highp float;
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const BEAM_FRAG = `
precision mediump float;
varying vec2 vUv;
uniform float uTime;
uniform float uIntensity;
uniform float uSweep;      // 0..1 vertical sweep position
uniform vec3  uColorA;
uniform vec3  uColorB;

void main() {
  // vertical soft band
  float band = smoothstep(0.16, 0.0, abs(vUv.y - 0.5));
  // animated sub-lines travelling inside the band
  float lines = 0.5 + 0.5 * sin((vUv.x * 60.0 - uTime * 14.0)) * sin((vUv.y * 8.0 + uTime * 6.0));
  float edge = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x);
  float a = band * (0.35 + 0.65 * lines) * edge * uIntensity;
  vec3 col = mix(uColorA, uColorB, vUv.x);
  gl_FragColor = vec4(col * (0.8 + lines * 0.7), a * 0.85);
}`;

export class EnergyFX {
  constructor(app) {
    this.app = app;
    this.stage = 0;
    this.charge = { value: 0, hand: "R" };
    this.waves = [];
    this.trails = { L: [], R: [] };
    this._scanY = 0;
    this._scanActive = false;
    this._initGL();
  }

  _initGL() {
    this.gl = false;
    try {
      const ps = this.app.particles;
      if (!ps || ps.mode2d || !ps.scene) return;
      const W = this.app.glC.width || 640, H = this.app.glC.height || 480;
      const geo = new THREE.PlaneGeometry(1, 1);
      this.beamUniforms = {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uSweep: { value: 0.5 },
        uColorA: { value: new THREE.Color(0.95, 0.2, 0.3) },
        uColorB: { value: new THREE.Color(0.2, 0.45, 1.0) },
      };
      const mat = new THREE.ShaderMaterial({
        uniforms: this.beamUniforms,
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      });
      this.beam = new THREE.Mesh(geo, mat);
      this.beam.renderOrder = 5;
      ps.scene.add(this.beam);
      this.gl = true;
    } catch (err) {
      console.warn("[energy] GL beam unavailable, using 2D fallback:", err && err.message);
      this.gl = false;
    }
  }

  /* ============================== state ============================== */
  setStage(s) {
    this.stage = s;
    this._scanActive = s === 1;
  }

  reset() {
    this.stage = 0;
    this._scanActive = false;
    this.waves.length = 0;
    this.charge.value = 0;
    this.trails.L.length = 0;
    this.trails.R.length = 0;
  }

  setCharge(value, hand) {
    this.charge.value = value;
    this.charge.hand = hand || "R";
  }

  wave(x, y, power) {
    this.waves.push({ x, y, t: 0, power: power || 1 });
    if (this.waves.length > 5) this.waves.shift();
  }

  /* ============================== update ============================== */
  update(dt, t) {
    this._t = t;
    if (this._scanActive) {
      this._scanY = (t * 0.28) % 1.2;
    }
    for (const w of this.waves) w.t += dt;
    this.waves = this.waves.filter((w) => w.t < 1.1);
  }

  renderGL(t) {
    if (!this.gl) {
      this._beam2dState = { active: this._scanActive, sweep: this._scanY };
      return;
    }
    const W = this.app.glC.width, H = this.app.glC.height;
    const intensity = this._scanActive ? 1.0 : 0;
    this.beamUniforms.uTime.value = t;
    this.beamUniforms.uIntensity.value += (intensity - this.beamUniforms.uIntensity.value) * 0.08;
    this.beamUniforms.uSweep.value = this._scanY;
    const bandH = H * 0.055;
    this.beam.scale.set(W * 1.05, bandH, 1);
    this.beam.position.set(W / 2, H * this._scanY, 0);
    this.beam.visible = this.beamUniforms.uIntensity.value > 0.01;
  }

  /* ============================ fx canvas draws ============================ */
  drawEnergyLines(ctx, rig, stage) {
    if (stage === 0) return;
    const alpha = stage === 1 ? 0.9 : stage === 2 ? 0.55 : 0.28;
    const W = ctx.canvas.width;
    const t = this._t || 0;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    const chains = [
      [rig.shoulderL, rig.elbowL, rig.wristL],
      [rig.shoulderR, rig.elbowR, rig.wristR],
      [rig.shoulderL, rig.shMid, rig.shoulderR],
      [rig.hipL, rig.hipMid, rig.hipR],
      [rig.shMid, rig.chest, rig.hipMid],
    ];
    for (const chain of chains) {
      const pts = chain.filter(Boolean).filter((p) => p.vis > 0.25);
      if (pts.length < 2) continue;
      const grad = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[pts.length - 1].x, pts[pts.length - 1].y);
      grad.addColorStop(0, "rgba(255, 60, 75, " + alpha + ")");
      grad.addColorStop(1, "rgba(70, 110, 255, " + alpha + ")");
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([9, 7]);
      ctx.lineDashOffset = -t * 46;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      ctx.setLineDash([]);

      // travelling pulse dot along the chain
      const total = pts.length - 1;
      const tt = (t * 0.6) % 1;
      const seg = Math.min(total - 1, Math.floor(tt * total));
      const ft = tt * total - seg;
      const A = pts[seg], B = pts[seg + 1];
      const px = A.x + (B.x - A.x) * ft, py = A.y + (B.y - A.y) * ft;
      const g2 = ctx.createRadialGradient(px, py, 0, px, py, 9);
      g2.addColorStop(0, "rgba(255, 230, 240, 0.95)");
      g2.addColorStop(1, "rgba(255, 60, 75, 0)");
      ctx.fillStyle = g2;
      ctx.beginPath();
      ctx.arc(px, py, 9, 0, Math.PI * 2);
      ctx.fill();
    }

    // subtle electrical sparks on the skeleton while nanotech runs
    if (stage === 1 && Math.random() < 0.25 && rig.anchors.length) {
      const a = rig.anchors[(Math.random() * rig.anchors.length) | 0];
      const b = rig.anchors[(Math.random() * rig.anchors.length) | 0];
      ctx.strokeStyle = "rgba(255,255,255,0.75)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      const mx = (a.x + b.x) / 2 + (Math.random() - 0.5) * 26;
      const my = (a.y + b.y) / 2 + (Math.random() - 0.5) * 26;
      ctx.quadraticCurveTo(mx, my, b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawHudMarkers(ctx, rig, stage, t) {
    if (stage !== 1) return;
    const { shoulderL, shoulderR, hipL, hipR, chest } = rig;
    if (!shoulderL || !shoulderR || !hipL || !hipR) return;
    const minX = Math.min(shoulderL.x, hipL.x) - 26;
    const maxX = Math.max(shoulderR.x, hipR.x) + 26;
    const minY = Math.min(shoulderL.y, shoulderR.y) - 30;
    const maxY = Math.max(hipL.y, hipR.y) + 26;
    const L = 16;
    ctx.save();
    ctx.strokeStyle = "rgba(89, 215, 255, 0.8)";
    ctx.lineWidth = 1.6;
    const corner = (x, y, dx, dy) => {
      ctx.beginPath();
      ctx.moveTo(x + dx * L, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + dy * L);
      ctx.stroke();
    };
    corner(minX, minY, 1, 1); corner(maxX, minY, -1, 1);
    corner(minX, maxY, 1, -1); corner(maxX, maxY, -1, -1);

    // rotating chest reticle
    if (chest) {
      const r = rig.unit * 0.5;
      ctx.translate(chest.x, chest.y);
      ctx.rotate(t * 1.4);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 1.5);
      ctx.stroke();
      ctx.rotate(Math.PI);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, 0, Math.PI * 1.3);
      ctx.stroke();
    }
    ctx.restore();

    // scanning readout text
    ctx.save();
    ctx.font = "10px monospace";
    ctx.fillStyle = "rgba(89, 215, 255, 0.85)";
    ctx.fillText("SCANNING BIOMETRICS ... " + Math.round((t * 61) % 100) + "%", minX, minY - 8);
    ctx.restore();
  }

  drawCharge(ctx, rig) {
    const v = this.charge.value;
    if (v <= 0.02) return;
    const wrist = this.charge.hand === "L" ? rig.wristL : rig.wristR;
    if (!wrist) return;
    const r = rig.handR * (1.4 + v * 1.6);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const g = ctx.createRadialGradient(wrist.x, wrist.y, 2, wrist.x, wrist.y, r);
    const mix = v;
    g.addColorStop(0, `rgba(255, ${200 - mix * 120}, ${140 - mix * 100}, ${0.5 + v * 0.4})`);
    g.addColorStop(1, "rgba(255, 60, 40, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(wrist.x, wrist.y, r, 0, Math.PI * 2);
    ctx.fill();

    // charge arcs
    ctx.strokeStyle = `rgba(255, 190, 120, ${0.4 + v * 0.5})`;
    ctx.lineWidth = 2;
    const arcs = 2 + Math.round(v * 3);
    for (let i = 0; i < arcs; i++) {
      const a0 = this._t * (3 + i) + i * 2.1;
      ctx.beginPath();
      ctx.arc(wrist.x, wrist.y, r * (0.7 + i * 0.18), a0, a0 + 1.2 + v * 1.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawWaves(ctx) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const w of this.waves) {
      const p = w.t / 1.1;
      const r = 30 + p * 320 * w.power;
      const alpha = (1 - p) * 0.5;
      const g = ctx.createRadialGradient(w.x, w.y, r * 0.75, w.x, w.y, r);
      g.addColorStop(0, "rgba(255, 255, 255, 0)");
      g.addColorStop(0.72, `rgba(255, 90, 110, ${alpha})`);
      g.addColorStop(1, "rgba(90, 120, 255, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(w.x, w.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  draw2DBeam(ctx) {
    // 2D fallback for the scanning beam when WebGL is unavailable
    if (!this._scanActive) return;
    const W = ctx.canvas.width, H = ctx.canvas.height;
    const y = H * this._scanY;
    const g = ctx.createLinearGradient(0, y - 26, 0, y + 26);
    g.addColorStop(0, "rgba(255, 60, 75, 0)");
    g.addColorStop(0.5, "rgba(120, 130, 255, 0.4)");
    g.addColorStop(1, "rgba(255, 60, 75, 0)");
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = g;
    ctx.fillRect(0, y - 26, W, 52);
    ctx.restore();
  }

  /* --------------------------- motion trails (HIGH) --------------------------- */
  updateTrails(rig, dt, enabled) {
    if (!enabled) { this.trails.L.length = 0; this.trails.R.length = 0; return; }
    for (const [side, wrist] of [["L", rig.wristL], ["R", rig.wristR]]) {
      const arr = this.trails[side];
      if (wrist && wrist.vis > 0.3) {
        arr.push({ x: wrist.x, y: wrist.y, t: 0 });
        if (arr.length > 14) arr.shift();
      }
      for (const p of arr) p.t += dt;
      while (arr.length && arr[0].t > 0.45) arr.shift();
    }
  }

  drawTrails(ctx) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const side of ["L", "R"]) {
      const arr = this.trails[side];
      if (arr.length < 3) continue;
      for (let i = 1; i < arr.length; i++) {
        const a = arr[i - 1], b = arr[i];
        const fade = (1 - b.t / 0.45) * 0.35;
        ctx.strokeStyle = side === "L"
          ? `rgba(255, 70, 85, ${fade})` : `rgba(90, 120, 255, ${fade})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
