/**
 * particles.js - nanotech particle system.
 *
 * Primary path : Three.js points driven by the suit.vert / suit.frag GLSL
 *                shaders (GPU, additive blending, one draw call).
 * Fallback path: if WebGL is unavailable (very old drivers / llvmpipe
 *                without GL), the same particle simulation is drawn on the
 *                fx canvas with 2D primitives so the experience never dies.
 *
 * Modes:
 *   idle      sparse ambient motes (stage 0)
 *   converge  particles rush from a spawn ring toward body landmarks (stage 1)
 *   assemble  tighter orbit + emission at assembly fronts (stage 2)
 *   ambient   gentle settled glow once the suit is online (stage 3)
 */

const COUNTS = { low: 190, medium: 430, high: 820 };

// palette (matched to the suit): red, blue, white sparks
const PALETTE = [
  [1.0, 0.18, 0.26],
  [0.16, 0.42, 1.0],
  [1.0, 0.94, 0.98],
];

export class ParticleSystem {
  constructor(app) {
    this.app = app;
    this.quality = "medium";
    this.intensity = 1.0;
    this.mode = "idle";
    this.mode2d = false;          // true when running the 2D fallback
    this.max = COUNTS.medium;
    this.targets = [];
    this.time = 0;

    this._initGL();
  }

  /* ============================== init ============================== */
  _initGL() {
    this.mode2d = true;
    try {
      if (typeof THREE === "undefined") return;
      const canvas = this.app.glC;
      this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, depth: false });
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.setPixelRatio(1);
      this.scene = new THREE.Scene();
      this.camera = new THREE.OrthographicCamera(0, 100, 0, 100, -100, 100);
      this._buildPoints(this.max);
      this.mode2d = false;
    } catch (err) {
      console.warn("[particles] WebGL unavailable, using 2D fallback:", err && err.message);
      this.mode2d = true;
      this.app.toast("WebGL unavailable - particles running in 2D mode", "warn", 4000);
    }
  }

  _buildPoints(n) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const alpha = new Float32Array(n);
    this.sim = new Array(n);
    for (let i = 0; i < n; i++) {
      this.sim[i] = this._newParticle(i, null);
    }
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
    geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
    geo.setAttribute("aAlpha", new THREE.BufferAttribute(alpha, 1));

    this.uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: SHADER_VERT,
      fragmentShader: SHADER_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.scene.add(this.points);
    this.geo = geo;
  }

  _newParticle(i, W) {
    const roll = Math.random();
    const color = PALETTE[roll < 0.5 ? 0 : roll < 0.82 ? 1 : 2];
    return {
      x: 0, y: 0,
      tx: 0, ty: 0,
      targetIdx: -1,
      speed: 0.5 + Math.random() * 1.4,
      size: 2.2 + Math.random() * 3.4,
      alpha: 0.25 + Math.random() * 0.75,
      color,
      phase: Math.random() * Math.PI * 2,
      jitter: 1.2 + Math.random() * 2.4,
      active: false,
    };
  }

  /* ============================ configuration ============================ */
  setQuality(q) {
    this.quality = q;
    const want = Math.round(COUNTS[q] * Math.max(0.2, this.intensity));
    if (want <= this.max) return;         // shrink is handled by alpha=0
    // grow: rebuild buffers (rare)
    if (!this.mode2d) {
      this.scene.remove(this.points);
      this.geo.dispose();
      this.max = Math.min(1400, want);
      this._buildPoints(this.max);
    } else {
      this.max = Math.min(1400, want);
    }
  }

  setIntensity(mult) {
    this.intensity = Math.max(0.15, Math.min(1.5, mult));
    const want = Math.round(COUNTS[this.quality] * this.intensity);
    if (this.mode2d) { this.max = Math.min(1400, want); return; }
    if (want > this.max && want <= 1400) {
      this.scene.remove(this.points);
      this.geo.dispose();
      this.max = want;
      this._buildPoints(this.max);
    }
  }

  setMode(m) {
    if (this.mode === m) return;
    this.mode = m;
    if (!this.mode2d) {
      for (let i = 0; i < this.sim.length; i++) {
        const p = this.sim[i];
        if (m === "converge" || m === "assemble") {
          this._respawn(p, this.app.glC.width, this.app.glC.height);
          p.active = i < this.max * 0.9;
        } else if (m === "ambient") {
          p.active = i < this.max * 0.45;
        } else {
          p.active = i < this.max * 0.18;
        }
      }
    }
  }

  reset() {
    if (!this.mode2d) {
      for (const p of this.sim) { p.active = false; p.alpha = 0; }
      this.setMode("idle");
    }
    this.mode = "idle";
  }

  setTargets(anchors, stage) {
    this.targets = anchors || [];
  }

  /* ============================== update ============================== */
  update(dt, t) {
    this.time = t;
    if (this.mode2d) return;
    const W = this.app.glC.width, H = this.app.glC.height;
    const pos = this.geo.attributes.position.array;
    const col = this.geo.attributes.aColor.array;
    const size = this.geo.attributes.aSize.array;
    const alpha = this.geo.attributes.aAlpha.array;
    const n = Math.min(this.sim.length, this.max);
    const converge = this.mode === "converge" || this.mode === "assemble";
    const jitterK = this.mode === "assemble" ? 0.4 : 1.0;

    for (let i = 0; i < this.sim.length; i++) {
      const p = this.sim[i];
      if (i >= n || !p.active) {
        pos[i * 3] = -9999; pos[i * 3 + 1] = -9999;
        alpha[i] = 0;
        continue;
      }

      // pick a target landmark
      if (this.targets.length > 0 && (p.targetIdx < 0 || Math.random() < 0.02)) {
        p.targetIdx = (Math.random() * this.targets.length) | 0;
      }
      const tgt = this.targets[p.targetIdx] || { x: W / 2, y: H / 2 };

      if (converge) {
        const k = 1 - Math.exp(-dt * (1.6 + p.speed * 2.2));
        p.x += (tgt.x - p.x) * k;
        p.y += (tgt.y - p.y) * k;
        // settle orbit when close
        const d = Math.hypot(tgt.x - p.x, tgt.y - p.y);
        if (d < 14) {
          const ang = t * (0.8 + p.speed * 0.7) + p.phase;
          const rad = 10 + 9 * Math.sin(t * 1.7 + p.phase);
          p.x = tgt.x + Math.cos(ang) * rad;
          p.y = tgt.y + Math.sin(ang) * rad;
        }
        p.x += Math.sin(t * 3 + p.phase) * p.jitter * jitterK;
        p.y += Math.cos(t * 2.6 + p.phase * 1.3) * p.jitter * jitterK;
        p.alpha = Math.min(1, p.alpha + dt * 2);
      } else {
        // ambient: slow drift around assigned target
        if (Math.hypot(tgt.x - p.x, tgt.y - p.y) > 200 || Math.random() < 0.005) {
          p.x = tgt.x + (Math.random() - 0.5) * 80;
          p.y = tgt.y + (Math.random() - 0.5) * 80;
        }
        p.x += Math.sin(t * 0.9 + p.phase) * 14 * dt;
        p.y += Math.cos(t * 0.8 + p.phase * 1.7) * 14 * dt;
        p.alpha = 0.32 + 0.3 * Math.sin(t * 2 + p.phase);
      }

      // respawn occasionally to keep the "rush" alive during stage 1
      if (converge && Math.random() < 0.004) {
        this._respawn(p, W, H);
      }

      pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = 0;
      col[i * 3] = p.color[0]; col[i * 3 + 1] = p.color[1]; col[i * 3 + 2] = p.color[2];
      size[i] = p.size;
      alpha[i] = p.alpha;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
    this.uniforms.uTime.value = t;
    this.uniforms.uPixelRatio.value = Math.min(window.devicePixelRatio || 1, 1.5);
  }

  _respawn(p, W, H) {
    const ang = Math.random() * Math.PI * 2;
    const rad = Math.hypot(W, H) * (0.42 + Math.random() * 0.25);
    p.x = W / 2 + Math.cos(ang) * rad;
    p.y = H / 2 + Math.sin(ang) * rad;
    p.targetIdx = -1;
    p.alpha = 0.15;
  }

  burst(x, y, count) {
    // quick radial spark burst (both paths)
    if (!this.mode2d) {
      const n = this.sim.length;
      for (let k = 0; k < count && k < n; k++) {
        const p = this.sim[(Math.random() * n) | 0];
        const ang = Math.random() * Math.PI * 2;
        const rad = 10 + Math.random() * 60;
        p.x = x + Math.cos(ang) * rad;
        p.y = y + Math.sin(ang) * rad;
        p.targetIdx = -1;
        p.alpha = 1;
        p.active = true;
      }
      this._burstFlash = { x, y, t: this.time };
    } else {
      this._burst2d = { x, y, t: 0, count: Math.min(count, 140) };
    }
  }

  /* ============================== render ============================== */
  resize(w, h) {
    if (this.mode2d) return;
    this.camera.left = 0; this.camera.right = w;
    this.camera.top = 0; this.camera.bottom = h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  render() {
    if (this.mode2d) return;   // drawn by app loop on fx canvas
    try {
      this.renderer.render(this.scene, this.camera);
    } catch (err) {
      console.warn("[particles] GL render failed, switching to 2D:", err && err.message);
      this._fallBack2D();
    }
  }

  _fallBack2D() {
    try { this.renderer.dispose(); } catch (e) { /* ignore */ }
    this.renderer = null; this.scene = null; this.camera = null;
    this.mode2d = true;
    if (!this._d2warned) {
      this.app.toast("Graphics fell back to 2D particle mode", "warn", 4000);
      this._d2warned = true;
    }
  }

  /* ------------------------- 2D fallback rendering ------------------------- */
  draw2D(ctx) {
    if (!this.mode2d) return;
    const W = this.app.fxC.width, H = this.app.fxC.height;
    const converge = this.mode === "converge" || this.mode === "assemble";
    const count = Math.min(this.max, converge ? this.max : Math.round(this.max * 0.25));
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < count; i++) {
      if (!this.sim[i]) this.sim[i] = this._newParticle(i);
      const p = this.sim[i];
      if (this.targets.length) {
        const tgt = this.targets[(i * 7 + ((this.time * 3) | 0)) % this.targets.length];
        if (converge) {
          const k = 1 - Math.exp(-0.06 * (1 + p.speed));
          p.x += (tgt.x - p.x) * k;
          p.y += (tgt.y - p.y) * k;
        } else {
          p.x = tgt.x + Math.sin(this.time * 1.1 + i) * 26;
          p.y = tgt.y + Math.cos(this.time * 0.9 + i * 1.3) * 26;
        }
      } else {
        p.x = (i * 37 + this.time * 20 * p.speed) % W;
        p.y = (i * 53 + Math.sin(this.time + i) * 30 + H / 2) % H;
      }
      const col = p.color;
      ctx.fillStyle = `rgba(${(col[0] * 255) | 0},${(col[1] * 255) | 0},${(col[2] * 255) | 0},${0.5 * p.alpha})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 0.9, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

/* ------------------------------ shader sources ------------------------------
 * Canonical copies live in effects/shaders/suit.vert and suit.frag (fetched by
 * shaders.js at boot). These embedded copies are the graceful fallback when
 * the page is opened without the local HTTP server (file://).
 * --------------------------------------------------------------------------- */
const SHADER_VERT = `precision highp float;
attribute float aSize;
attribute vec3 aColor;
attribute float aAlpha;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelRatio;
  gl_Position = projectionMatrix * mvPosition;
}`;

const SHADER_FRAG = `precision mediump float;
varying vec3 vColor;
varying float vAlpha;
uniform float uTime;
void main() {
  vec2 uv = gl_PointCoord - vec2(0.5);
  float d = length(uv);
  float core = smoothstep(0.5, 0.06, d);
  float halo = smoothstep(0.5, 0.0, d) * 0.55;
  float twinkle = 0.82 + 0.18 * sin(uTime * 5.0 + vColor.r * 37.0 + vColor.b * 21.0);
  float a = (core + halo) * vAlpha * twinkle;
  if (a < 0.012) discard;
  vec3 col = vColor * (0.8 + halo * 0.9);
  gl_FragColor = vec4(col, a);
}`;
