/**
 * controls.js - HUD wiring: buttons, settings modal, stats, toasts.
 */

export class Controls {
  constructor(app, sfx) {
    this.app = app;
    this.sfx = sfx;
    this.quality = "medium";

    this.btnSuitUp = document.getElementById("btnSuitUp");
    this.btnReset = document.getElementById("btnReset");
    this.btnWeb = document.getElementById("btnWeb");
    this.btnSound = document.getElementById("btnSound");
    this.btnFull = document.getElementById("btnFull");
    this.btnSettings = document.getElementById("btnSettings");

    this.stTracking = document.getElementById("stTracking");
    this.stFps = document.getElementById("stFps");
    this.stCvFps = document.getElementById("stCvFps");
    this.stQuality = document.getElementById("stQuality");
    this.progressFill = document.getElementById("progressFill");
    this.gestureReadout = document.getElementById("gestureReadout");

    this.stageItems = [...document.querySelectorAll("#stageList li")];
    this.partItems = [...document.querySelectorAll("#partList li")];

    this._bind();
  }

  _bind() {
    this.btnSuitUp.addEventListener("click", () => { this.sfx.click(); this.app.suitUp(); });
    this.btnReset.addEventListener("click", () => { this.sfx.click(); this.app.reset(); });
    this.btnWeb.addEventListener("click", () => { this.app.shootWeb("R"); });
    this.btnSound.addEventListener("click", () => this.toggleSound());
    this.btnFull.addEventListener("click", () => this.toggleFullscreen());
    this.btnSettings.addEventListener("click", () => {
      document.getElementById("settingsModal").classList.toggle("hidden");
    });
    document.getElementById("btnCloseSettings").addEventListener("click", () => {
      document.getElementById("settingsModal").classList.add("hidden");
    });

    const selQuality = document.getElementById("selQuality");
    selQuality.addEventListener("change", () => this.setQuality(selQuality.value));

    const selSuit = document.getElementById("selSuitQuality");
    selSuit.addEventListener("change", () => {
      this.app.setSuitQuality(selSuit.value);
      this.toast(`SUIT QUALITY: ${selSuit.value.toUpperCase()}`, "ok", 1500);
    });

    const rng = document.getElementById("rngParticles");
    rng.addEventListener("input", () => {
      this.app.particleIntensity = rng.value / 100;
    });

    const selRes = document.getElementById("selResolution");
    selRes.addEventListener("change", () => {
      this.app.setResolution(selRes.value);
      this.toast("SWITCHING CAMERA RESOLUTION...", "ok", 2200);
    });

    document.getElementById("chkGestures").addEventListener("change", (e) => {
      this.app.gestureEnabled = e.target.checked;
      this.app.sendConfig();
    });
    document.getElementById("chkSeg").addEventListener("change", (e) => {
      this.app.segEnabled = e.target.checked;
      this.app.sendConfig();
      if (!e.target.checked) this.app.setBgDim(0);
    });
  }

  setQuality(q) {
    if (!["low", "medium", "high"].includes(q)) return;
    this.quality = q;
    document.getElementById("selQuality").value = q;
    this.app.particles.setQuality(q);
    this.app.sendConfig();
    this.stQuality.textContent = q.toUpperCase();
    this._lowWarnReset();
  }

  _lowWarnReset() {
    // allow the auto-downgrade toast to appear again after a manual change
    if (this.app._lowWarned !== undefined) this.app._lowWarned = false;
  }

  toggleSound() {
    const muted = this.sfx.toggle();
    this.btnSound.classList.toggle("active", !muted);
    this.btnSound.textContent = muted ? "MUT" : "SND";
    this.toast(muted ? "SOUND MUTED" : "SOUND ON", "ok", 1200);
  }

  toggleFullscreen() {
    const el = document.getElementById("app");
    if (!document.fullscreenElement) {
      el.requestFullscreen && el.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen && document.exitFullscreen();
    }
  }

  setSuitButton(active) {
    // during / after the sequence the primary button becomes informational
    this.btnSuitUp.disabled = active;
    this.btnSuitUp.textContent = active ? "SUITING..." : "SUIT UP";
  }

  updateStats(app) {
    // fps
    this.stFps.textContent = app.renderFps + " FPS";
    this.stCvFps.textContent = (app.cvFps > 0 ? Math.round(app.cvFps) : "--") + " FPS";
    this.stFps.className = app.renderFps >= 15 ? "ok" : app.renderFps >= 10 ? "warn" : "bad";

    // tracking
    const lost = app.tracking === "lost" || !app.latestFrame;
    const partial = app.tracking === "partial";
    this.stTracking.textContent = lost ? "LOST" : partial ? "PARTIAL" : "LOCKED";
    this.stTracking.className = lost ? "bad" : partial ? "warn" : "ok";

    // progress + stage list
    const suit = app.suit;
    this.progressFill.style.width = Math.round((suit ? suit.overall : 0) * 100) + "%";
    const stage = suit ? suit.stage : 0;
    this.stageItems.forEach((li, i) => {
      li.classList.toggle("done", i < stage || (stage === 3 && i <= 3));
      li.classList.toggle("active", i === stage && stage !== 3);
    });
    if (stage === 3) this.stageItems[3].classList.add("done");

    // parts checklist
    const map = {
      gloves: suit ? suit.parts.gloves : 0,
      armL: suit ? suit.parts.armL : 0,
      armR: suit ? suit.parts.armR : 0,
      chest: suit ? suit.parts.chest : 0,
      emblem: suit ? suit.parts.emblem : 0,
      legs: suit ? Math.min(suit.parts.legL, suit.parts.legR) : 0,
      boots: suit ? suit.parts.boots : 0,
      shoulders: suit ? Math.min(suit.parts.shoulders, suit.parts.neck) : 0,
      mask: suit ? suit.parts.mask : 0,
      lenses: suit ? suit.parts.lenses : 0,
    };
    for (const li of this.partItems) {
      const v = map[li.dataset.part] || 0;
      li.classList.toggle("done", v >= 0.98);
    }

    this.gestureReadout.textContent = app.gestureReadout || "--";
  }

  toast(msg, kind, ms) {
    this.app.toast(msg, kind, ms);
  }
}
