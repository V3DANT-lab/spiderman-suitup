/**
 * SPIDER-OS app.js - frontend orchestrator.
 *
 * Layer stack (bottom -> top):
 *   #videoCanvas  camera preview (JPEG frames streamed by the Python backend)
 *   #bgDim        cinematic background darkening with a person-shaped cutout
 *   #suitCanvas   landmark-aligned suit overlays (body + mask)
 *   #glCanvas     WebGL: nanotech particles + scanning beams (2D fallback)
 *   #fxCanvas     webs, shockwaves, charge rings, HUD markers
 *
 * All coordinates flow in normalized [0..1] display space from the backend;
 * body_alignment.js converts + smooths them into canvas pixels so every
 * effect stays glued to the real body.
 */

import { BodyAlignment } from "./suit/body_alignment.js";
import { SuitController } from "./suit/suitup.js";
import { MaskRenderer } from "./suit/mask.js";
import { WebFX } from "./suit/web_shooting.js";
import { ParticleSystem } from "./effects/particles.js";
import { EnergyFX } from "./effects/energy.js";
import { Controls } from "./ui/controls.js";
import { SFX } from "./ui/sfx.js";

const QUALITY_SUIT = {
  low: { webbing: false, gradients: false, fabric: false, trails: false, dpr: 1 },
  medium: { webbing: true, gradients: true, fabric: false, trails: false, dpr: 1 },
  high: { webbing: true, gradients: true, fabric: true, trails: true, dpr: 1.4 },
};

class App {
  constructor() {
    // -------- DOM refs
    this.stageEl = document.getElementById("stage");
    this.canvases = ["videoCanvas", "bgDim", "suitCanvas", "glCanvas", "fxCanvas"]
      .map((id) => document.getElementById(id));
    this.videoC = this.canvases[0];
    this.bgDimC = this.canvases[1];
    this.suitC = this.canvases[2];
    this.glC = this.canvases[3];
    this.fxC = this.canvases[4];
    this.flashEl = document.getElementById("flash");
    this.distortEl = document.getElementById("distort");
    this.splashEl = document.getElementById("splash");
    this.splashText = document.getElementById("splashText");
    this.errorCard = document.getElementById("errorCard");
    this.toastEl = document.getElementById("toast");

    // -------- state
    this.wsUrl = `ws://${location.hostname || "127.0.0.1"}:8765`;
    this.ws = null;
    this.connected = false;
    this.hello = null;
    this.reconnectDelay = 800;
    this.reconnectTries = 0;
    this.stopped = false;

    this.latestFrame = null;      // newest landmark snapshot
    this.pendingBitmap = null;    // newest preview bitmap
    this.latestSeg = null;        // newest seg payload
    this.segBitmapDirty = true;
    this.aspect = 4 / 3;

    this.stage = 0;               // 0 idle, 1 nanotech, 2 assembly, 3 suited
    this.tracking = "lost";
    this._lastEventName = 0;
    this.lastGoodPoseTime = 0;
    this.gestureReadout = "--";
    this.gestureEnabled = true;
    this.segEnabled = true;
    this.particleIntensity = 1.0;
    this.suitQualityKey = "medium";
    this.suitQuality = "medium";   // active suit render quality (low|medium|high)
    this.resolution = "640x480";
    this.demo = false;

    // fps meters
    this.renderFps = 0;
    this._fpsFrames = 0;
    this._fpsTime = 0;
    this.cvFps = 0;

    // -------- modules (created in start())
    this.align = new BodyAlignment();
    this.mask = null;
    this.suit = null;
    this.webfx = null;
    this.particles = null;
    this.energy = null;
    this.sfx = new SFX();
    this.controls = null;

    this._lastT = performance.now();
    this._bindGlobalHandlers();
  }

  /* ============================== boot ============================== */
  start() {
    this.resize();
    window.addEventListener("resize", () => this.resize());

    // modules that need canvas sizes
    this.mask = new MaskRenderer(this);
    this.particles = new ParticleSystem(this);
    this.energy = new EnergyFX(this);
    this.suit = new SuitController(this);
    this.webfx = new WebFX(this);
    this.controls = new Controls(this, this.sfx);
    this.suit.bind(this.energy, this.particles, this.sfx);

    this.connect();
    requestAnimationFrame((t) => this.loop(t));
  }

  /* ============================ websocket ============================ */
  connect() {
    this.setError(null);
    this.splashEl.classList.remove("hidden");
    this.splashText.textContent = "CONNECTING TO SPIDER-OS BACKEND";
    try {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.binaryType = "blob";
    } catch (e) {
      this.onWsClosed();
      return;
    }
    this.ws.onopen = () => {
      this.connected = true;
      this.reconnectTries = 0;
      this.reconnectDelay = 800;
      this.sendConfig();
    };
    this.ws.onmessage = (ev) => this.onMessage(ev.data);
    this.ws.onclose = () => this.onWsClosed();
    this.ws.onerror = () => { /* onclose follows */ };
  }

  onWsClosed() {
    this.connected = false;
    if (this.stopped) return;
    this.reconnectTries++;
    if (this.reconnectTries <= 12) {
      this.splashText.textContent = "RECONNECTING... (" + this.reconnectTries + ")";
      setTimeout(() => this.connect(), this.reconnectDelay);
      this.reconnectDelay = Math.min(4000, this.reconnectDelay * 1.4);
    } else {
      this.splashEl.classList.add("hidden");
      this.setError(
        "BACKEND UNREACHABLE",
        "Could not reach the Python backend at " + this.wsUrl + ".",
        "Start it with:  ./run.sh\nor:  python backend/main.py\n(then press RETRY)",
        true
      );
    }
  }

  onMessage(data) {
    if (data instanceof Blob) {
      data.arrayBuffer().then((buf) => this.onFrameBytes(buf));
      return;
    }
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    switch (msg.type) {
      case "hello":
        this.hello = msg;
        this.demo = !!msg.demo;
        this.aspect = msg.width / msg.height || 4 / 3;
        this.cvFps = msg.backend_fps || 0;
        this.resize();
        this.splashEl.classList.add("hidden");
        this.toast(this.demo ? "DEMO MODE - synthetic actor (no camera)" : "BACKEND LINKED", "ok");
        break;
      case "frame":
        this.latestFrame = msg;
        this.cvFps = msg.fps || this.cvFps;
        this.tracking = msg.tracking || "lost";
        if (this.tracking !== "lost") this.lastGoodPoseTime = performance.now();
        if (msg.seg) { this.latestSeg = msg.seg; this.segBitmapDirty = true; }
        // live gesture readout (first tracked hand)
        if (msg.hands && msg.hands.length > 0) {
          const names = { open: "OPEN PALM", fist: "FIST", point: "POINTING", other: "HAND" };
          this.gestureReadout = names[msg.hands[0].gesture] || "HAND";
        } else if (performance.now() - this._lastEventName > 1200) {
          this.gestureReadout = "--";
        }
        break;
      case "gesture":
        this._lastEventName = performance.now();
        this.gestureReadout = msg.name.replace("_", " ").toUpperCase();
        this.onGesture(msg);
        break;
      case "charge":
        this.energy.setCharge(msg.value, msg.hand);
        if (msg.value > 0.03) { this.sfx.chargeStart(); this.sfx.chargeUpdate(msg.value); }
        else this.sfx.chargeStop();
        break;
      case "status":
        if (msg.fps) this.cvFps = msg.fps;
        break;
      case "error":
        this.onError(msg);
        break;
      case "pong":
        break;
    }
  }

  onFrameBytes(buf) {
    // binary frame = 0x01 + JPEG
    if (buf.byteLength < 2 || new Uint8Array(buf, 0, 1)[0] !== 1) return;
    const blob = new Blob([new Uint8Array(buf, 1)], { type: "image/jpeg" });
    if (typeof createImageBitmap === "function") {
      createImageBitmap(blob).then((bmp) => {
        // drop any not-yet-drawn frame so bitmaps never pile up
        if (this.pendingBitmap && this.pendingBitmap.close) this.pendingBitmap.close();
        this.pendingBitmap = bmp;
      }).catch(() => this._loadViaImg(blob));
    } else {
      this._loadViaImg(blob);
    }
  }

  _loadViaImg(blob) {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { this.pendingBitmap = img; URL.revokeObjectURL(url); };
    img.src = url;
  }

  /* ========================= events / actions ========================= */
  onGesture(msg) {
    switch (msg.name) {
      case "suit_up":
        if (this.stage === 0) this.suitUp();
        break;
      case "web_shoot":
        this.shootWeb(msg.hand || "R");
        break;
      case "particle_burst":
        if (this.stage >= 1) this.particleBurst();
        break;
      case "charge_release": {
        const rig = this.align.rig();
        const wrist = msg.hand === "L" ? rig.wristL : rig.wristR;
        this.energy.wave(wrist.x, wrist.y, msg.value || 1);
        this.particles.burst(wrist.x, wrist.y, Math.round(60 * (msg.value || 1)));
        this.sfx.release((msg.value || 1) * 0.9);
        this.flash(0.25, 90);
        break;
      }
    }
  }

  onError(msg) {
    if (msg.code === "camera_dead" || msg.code === "mediapipe") {
      this.setError(
        msg.code === "mediapipe" ? "TRACKING ENGINE FAULT" : "CAMERA FAULT",
        msg.message || "A backend error occurred.",
        msg.hint || "",
        true
      );
    } else {
      this.toast(msg.message || "Backend warning", "warn", 3800);
    }
  }

  setError(title, message, hint, showDemo) {
    if (!title) { this.errorCard.classList.add("hidden"); return; }
    document.getElementById("errTitle").textContent = title;
    document.getElementById("errMessage").textContent = message || "";
    document.getElementById("errHint").textContent = hint || "";
    document.getElementById("btnErrDemo").classList.toggle("hidden", !showDemo);
    this.errorCard.classList.remove("hidden");
  }

  toast(text, kind, ms) {
    this.toastEl.textContent = text;
    this.toastEl.className = kind || "";
    clearTimeout(this._toastT);
    this.toastEl.classList.remove("hidden");
    this._toastT = setTimeout(() => this.toastEl.classList.add("hidden"), ms || 2600);
  }

  suitUp() {
    if (this.stage !== 0) return;
    this.sfx.click();
    this.suit.activate();
    this.controls.setSuitButton(true);
  }

  reset() {
    this.sfx.reset();
    this.suit.reset();
    this.energy.reset();
    this.webfx.clear();
    this.particles.reset();
    this.controls.setSuitButton(false);
    this.setBgDim(0);
    this.toast("SYSTEM RESET", "ok", 1400);
  }

  shootWeb(side) {
    if (this.stage < 2 && !this.demo) { this.toast("SUIT REQUIRED FOR WEB SHOOTING", "warn", 1800); return; }
    const rig = this.align.rig();
    const frame = this.latestFrame;
    let origin = rig.wristR, dir = { x: 1, y: -0.2 };
    if (frame && frame.hands) {
      const hand = frame.hands.find((h) => h.side === side) || frame.hands[0];
      if (hand && hand.pts && hand.pts.length >= 21) {
        const w = hand.pts[0], tip = hand.pts[8];
        origin = { x: w[0] * this.suitC.width, y: w[1] * this.suitC.height };
        const dx = tip[0] - w[0], dy = tip[1] - w[1];
        const len = Math.hypot(dx, dy) || 1;
        dir = { x: dx / len, y: dy / len };
      }
    } else {
      origin = side === "L" ? rig.wristL : rig.wristR;
    }
    this.webfx.spawn(origin, dir);
    this.sfx.web();
  }

  particleBurst() {
    const rig = this.align.rig();
    this.particles.burst(rig.chest.x, rig.chest.y, 220);
    this.energy.wave(rig.chest.x, rig.chest.y, 1);
    this.sfx.burst();
    this.flash(0.3, 140);
    this.toast("PARTICLE BURST", "ok", 1200);
  }

  flash(strength, ms) {
    this.flashEl.style.transition = "none";
    this.flashEl.style.opacity = strength;
    requestAnimationFrame(() => {
      this.flashEl.style.transition = "opacity " + (ms || 160) + "ms ease-out";
      this.flashEl.style.opacity = 0;
    });
  }

  distortPulse() {
    this.distortEl.style.transition = "none";
    this.distortEl.style.opacity = 0.8;
    this.videoC.style.filter = "saturate(1.3) contrast(1.1) blur(1.2px)";
    setTimeout(() => {
      this.distortEl.style.transition = "opacity 420ms ease-out";
      this.distortEl.style.opacity = 0;
      this.videoC.style.filter = "saturate(0.92) contrast(1.03)";
    }, 130);
  }

  setBgDim(opacity) {
    document.getElementById("bgDim").style.opacity = opacity;
  }

  /* ============================== config ============================== */
  sendConfig() {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify({
      type: "config",
      quality: this.controls ? this.controls.quality : "medium",
      resolution: this.resolution,
      seg: this.segEnabled,
      gestures: this.gestureEnabled,
    }));
  }

  setResolution(res) {
    this.resolution = res;
    this.sendConfig();
  }

  setSuitQuality(key) {
    if (!QUALITY_SUIT[key]) return;
    this.suitQualityKey = key;
    this.suitQuality = key;
    this.resize();   // re-apply DPR policy
  }

  /* ============================ seg mask ============================ */
  drawSegDim() {
    if (!this.latestSeg || !this.segBitmapDirty) return;
    this.segBitmapDirty = false;
    const seg = this.latestSeg;
    if (!this._segCanvas) {
      this._segCanvas = document.createElement("canvas");
      this._segCtx = this._segCanvas.getContext("2d");
    }
    const w = seg.w, h = seg.h;
    this._segCanvas.width = w; this._segCanvas.height = h;
    const raw = atob(seg.rle);
    const img = this._segCtx.createImageData(w, h);
    const data = img.data;
    let p = 0, i = 0, value = 0;
    for (let k = 0; k < raw.length && p < data.length; k += 2) {
      const count = raw.charCodeAt(k), v = raw.charCodeAt(k + 1);
      value = v ? 255 : 0;
      for (let n = 0; n < count && p < data.length; n++) {
        data[p] = 255; data[p + 1] = 255; data[p + 2] = 255; data[p + 3] = value;
        p += 4; i++;
      }
    }
    this._segCtx.putImageData(img, 0, 0);

    const ctx = this.bgDimC.getContext("2d");
    const W = this.bgDimC.width, H = this.bgDimC.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "rgba(2, 5, 14, 0.95)";
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = "destination-out";
    ctx.imageSmoothing = true;
    ctx.drawImage(this._segCanvas, -W * 0.02, -H * 0.02, W * 1.04, H * 1.04);
    ctx.globalCompositeOperation = "source-over";
  }

  /* ============================== layout ============================== */
  resize() {
    const vw = window.innerWidth, vh = window.innerHeight;
    let w = vw, h = vh;
    if (vw / vh > this.aspect) { h = vh; w = vh * this.aspect; }
    else { w = vw; h = vw / this.aspect; }
    const dpr = Math.min(window.devicePixelRatio || 1, QUALITY_SUIT[this.suitQualityKey].dpr);
    const left = (vw - w) / 2, top = (vh - h) / 2;
    for (const c of this.canvases) {
      c.style.left = left + "px";
      c.style.top = top + "px";
      c.style.width = w + "px";
      c.style.height = h + "px";
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    if (this.particles) this.particles.resize(this.glC.width, this.glC.height);
    this.segBitmapDirty = true;
  }

  /* ============================ main loop ============================ */
  loop(tNow) {
    if (this.stopped) return;
    requestAnimationFrame((t) => this.loop(t));
    const dt = Math.min(0.1, (tNow - this._lastT) / 1000);
    this._lastT = tNow;

    // fps meter
    this._fpsFrames++;
    this._fpsTime += dt;
    if (this._fpsTime >= 0.5) {
      this.renderFps = Math.round(this._fpsFrames / this._fpsTime);
      this._fpsFrames = 0; this._fpsTime = 0;
      this.controls.updateStats(this);
      this._perfCheck();
    }

    // 1) preview frame
    const vctx = this.videoC.getContext("2d");
    if (this.pendingBitmap) {
      vctx.drawImage(this.pendingBitmap, 0, 0, this.videoC.width, this.videoC.height);
      if (this.pendingBitmap.close) this.pendingBitmap.close();
      this.pendingBitmap = null;
    } else if (this.demo && !this.hello) {
      vctx.fillStyle = "#0a0f1e";
      vctx.fillRect(0, 0, this.videoC.width, this.videoC.height);
    }

    // 2) body alignment + tracking-loss ghosting
    const frame = this.latestFrame;
    const lost = this.tracking === "lost";
    const ghost = lost && performance.now() - this.lastGoodPoseTime > 500;
    this.align.update(frame, this.suitC.width, this.suitC.height, dt, ghost);
    const rig = this.align.rig();

    // 3) cinematic background (needs seg mask + stage)
    if (this.stage >= 1 && this.segEnabled) this.drawSegDim();

    // 4) particles (+ GL beam uniforms must be set BEFORE the scene renders
    //    so the scanning beam never lags a frame behind the particles)
    this.energy.renderGL(tNow / 1000);
    this.particles.setTargets(rig.anchors, this.stage);
    this.particles.setIntensity(this.particleIntensity * (this.stage === 1 ? 1.5 : 1.0));
    this.particles.update(dt, tNow / 1000);
    this.particles.render();

    // 5) suit + mask (skip if no body for a long time)
    const sctx = this.suitC.getContext("2d");
    sctx.clearRect(0, 0, this.suitC.width, this.suitC.height);
    this.suit.update(dt, tNow / 1000);
    if (rig.hasBody) this.suit.draw(sctx, rig, this.latestFrame, tNow / 1000, ghost);

    // 6) fx layer: energy lines, HUD markers, charge, webs, waves
    const fctx = this.fxC.getContext("2d");
    fctx.clearRect(0, 0, this.fxC.width, this.fxC.height);
    this.energy.update(dt, tNow / 1000);
    if (rig.hasBody) {
      this.energy.drawEnergyLines(fctx, rig, this.stage);
      this.energy.drawHudMarkers(fctx, rig, this.stage, tNow / 1000);
      this.energy.drawCharge(fctx, rig);
      this.energy.updateTrails(rig, dt, this.suitQuality === "high" && this.stage === 3);
      this.energy.drawTrails(fctx);
    }
    this.energy.drawWaves(fctx);
    if (this.particles.mode2d) {
      this.energy.draw2DBeam(fctx);
      this.particles.draw2D(fctx);   // WebGL fallback path
    }
    this.webfx.update(dt, rig, this.latestFrame);
    this.webfx.draw(fctx);
  }

  _perfCheck() {
    if (this.renderFps < 11 && this.controls.quality !== "low" && !this._lowWarned) {
      this._lowWarned = true;
      this.toast("LOW FPS DETECTED - switching tracking to LOW. (Settings to adjust)", "warn", 4200);
      this.controls.setQuality("low");
    }
    if (this.cvFps > 0 && this.cvFps < 5 && this.controls.quality !== "low" && !this._cvDowngraded) {
      // CV loop is the bottleneck on weak CPUs: drop to LOW tracking quality
      // once instead of letting landmark updates crawl at a few FPS.
      this._cvDowngraded = true;
      this.toast("TRACKING CPU-BOUND - switching to LOW quality for smoother tracking", "warn", 4200);
      this.controls.setQuality("low");
    } else if (this.cvFps >= 9 && this._cvDowngraded && this.controls.quality === "low" && !this._lowWarned) {
      // recovered: allow a later downgrade again if load returns
      this._cvDowngraded = false;
    }
    if (this.cvFps > 0 && this.cvFps < 7 && !this._cvWarned) {
      this._cvWarned = true;
      this.toast("TRACKING SLOW - close other apps or set LOW quality", "warn", 4200);
    }
  }

  _bindGlobalHandlers() {
    document.getElementById("btnRetry").addEventListener("click", () => {
      this.reconnectTries = 0; this.connect();
    });
    document.getElementById("btnErrRetry").addEventListener("click", () => {
      this.setError(null); this.reconnectTries = 0; this.connect();
    });
    document.getElementById("btnErrDemo").addEventListener("click", () => {
      this.setError(null);
      this.toast("Restart backend with: python backend/main.py --demo", "warn", 6000);
    });

    window.addEventListener("keydown", (e) => {
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === "s" && this.stage === 0) this.suitUp();
      else if (k === "r") this.reset();
      else if (k === "m") this.controls.toggleSound();
      else if (k === "f") this.controls.toggleFullscreen();
      else if (k === "w") this.shootWeb("R");
    });
  }
}

const app = new App();
window.App = app;          // console access for debugging
app.start();
