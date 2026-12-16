/**
 * sfx.js - fully synthesized transformation sound effects (Web Audio).
 *
 * No audio files are shipped: every effect is generated from oscillators and
 * shaped noise so the whole app stays lightweight and offline-capable.
 * The AudioContext is created lazily on the first user gesture (browser
 * autoplay policy). Mute toggle persists for the session.
 */

export class SFX {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this._chargeOsc = null;
    this._chargeGain = null;
  }

  _ensure() {
    if (this.ctx) return true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.9;
      this.master.connect(this.ctx.destination);
      return true;
    } catch (e) {
      return false;
    }
  }

  toggle() {
    this.muted = !this.muted;
    if (this.master) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.9, this.ctx.currentTime, 0.05);
    }
    return this.muted;
  }

  _noiseBuffer(dur) {
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, Math.max(1, sr * dur), sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  _env(gain, t0, attack, peak, decay) {
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  }

  /* ------------------------------- effects ------------------------------- */
  click() {
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = "square";
    o.frequency.setValueAtTime(950, t);
    o.frequency.exponentialRampToValueAtTime(420, t + 0.06);
    this._env(g, t, 0.005, 0.10, 0.07);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.1);
  }

  nanotech() {
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    // rising hum
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(70, t);
    o.frequency.exponentialRampToValueAtTime(240, t + 3.6);
    const f = this.ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.setValueAtTime(300, t);
    f.frequency.exponentialRampToValueAtTime(1600, t + 3.6);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.10, t + 1.0);
    g.gain.setValueAtTime(0.10, t + 3.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 4.4);
    o.connect(f).connect(g).connect(this.master);
    o.start(t); o.stop(t + 4.5);
    // shimmering noise
    const n = this.ctx.createBufferSource();
    n.buffer = this._noiseBuffer(3.8);
    const nf = this.ctx.createBiquadFilter();
    nf.type = "bandpass";
    nf.frequency.setValueAtTime(900, t);
    nf.frequency.exponentialRampToValueAtTime(3400, t + 3.6);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(0.045, t + 1.2);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 3.8);
    n.connect(nf).connect(ng).connect(this.master);
    n.start(t);
  }

  assemble() {
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    const n = this.ctx.createBufferSource();
    n.buffer = this._noiseBuffer(0.5);
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.setValueAtTime(500, t);
    f.frequency.exponentialRampToValueAtTime(2600, t + 0.4);
    const g = this.ctx.createGain();
    this._env(g, t, 0.03, 0.14, 0.45);
    n.connect(f).connect(g).connect(this.master);
    n.start(t);
  }

  stamp() {
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(220, t);
    o.frequency.exponentialRampToValueAtTime(90, t + 0.18);
    this._env(g, t, 0.008, 0.3, 0.22);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.3);
  }

  eyes() {
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    for (const [freq, dt] of [[880, 0], [1320, 0.07]]) {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = "sine";
      o.frequency.value = freq;
      this._env(g, t + dt, 0.01, 0.16, 0.5);
      o.connect(g).connect(this.master);
      o.start(t + dt); o.stop(t + dt + 0.6);
    }
  }

  complete() {
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    const notes = [[523, 0], [659, 0.1], [784, 0.2], [1046, 0.32]];
    for (const [freq, dt] of notes) {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = "triangle";
      o.frequency.value = freq;
      this._env(g, t + dt, 0.02, 0.13, 0.9);
      o.connect(g).connect(this.master);
      o.start(t + dt); o.stop(t + dt + 1.0);
    }
    // cinematic whoosh
    const n = this.ctx.createBufferSource();
    n.buffer = this._noiseBuffer(0.8);
    const f = this.ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.setValueAtTime(2400, t);
    f.frequency.exponentialRampToValueAtTime(200, t + 0.7);
    const g = this.ctx.createGain();
    this._env(g, t, 0.05, 0.16, 0.75);
    n.connect(f).connect(g).connect(this.master);
    n.start(t);
  }

  web() {
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    // thwip: fast downward pitch
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = "square";
    o.frequency.setValueAtTime(1400, t);
    o.frequency.exponentialRampToValueAtTime(320, t + 0.11);
    this._env(g, t, 0.005, 0.16, 0.12);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.16);
    // airy snap
    const n = this.ctx.createBufferSource();
    n.buffer = this._noiseBuffer(0.16);
    const f = this.ctx.createBiquadFilter();
    f.type = "highpass";
    f.frequency.value = 2200;
    const ng = this.ctx.createGain();
    this._env(ng, t, 0.004, 0.1, 0.14);
    n.connect(f).connect(ng).connect(this.master);
    n.start(t);
  }

  burst() {
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    const n = this.ctx.createBufferSource();
    n.buffer = this._noiseBuffer(0.6);
    const f = this.ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.setValueAtTime(3200, t);
    f.frequency.exponentialRampToValueAtTime(150, t + 0.5);
    const g = this.ctx.createGain();
    this._env(g, t, 0.01, 0.26, 0.55);
    n.connect(f).connect(g).connect(this.master);
    n.start(t);
  }

  chargeStart() {
    if (!this._ensure() || this.muted) return;
    if (this._chargeOsc) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(110, t);
    o.frequency.linearRampToValueAtTime(860, t + 1.8);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.12, t + 0.3);
    o.connect(g).connect(this.master);
    o.start(t);
    this._chargeOsc = o;
    this._chargeGain = g;
  }

  chargeUpdate(value) {
    if (this._chargeOsc && this.ctx) {
      this._chargeOsc.frequency.setTargetAtTime(110 + value * 750, this.ctx.currentTime, 0.08);
    }
  }

  chargeStop() {
    if (this._chargeOsc && this.ctx) {
      const t = this.ctx.currentTime;
      this._chargeGain.gain.setTargetAtTime(0.0001, t, 0.05);
      this._chargeOsc.stop(t + 0.25);
      this._chargeOsc = null;
      this._chargeGain = null;
    }
  }

  release(power) {
    this.chargeStop();
    if (!this._ensure() || this.muted) return;
    this.burst();
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(160 + power * 120, t);
    o.frequency.exponentialRampToValueAtTime(60, t + 0.4);
    this._env(g, t, 0.01, 0.24 + power * 0.12, 0.45);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.5);
  }

  reset() {
    this.chargeStop();
    if (!this._ensure() || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(400, t);
    o.frequency.exponentialRampToValueAtTime(140, t + 0.35);
    this._env(g, t, 0.01, 0.12, 0.4);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.5);
  }
}
