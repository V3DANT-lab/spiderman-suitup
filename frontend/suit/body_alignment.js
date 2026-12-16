/**
 * body_alignment.js
 *
 * Converts normalized MediaPipe landmarks into smoothed canvas-pixel
 * coordinates and derives a "rig": every anchor point, limb frame and
 * width the suit renderer needs.
 *
 * Robustness strategy:
 *  - per-landmark EMA smoothing + outlier rejection (no teleports)
 *  - when a landmark disappears (visibility low) the last value is held
 *    and fades out ("ghost" mode keeps the suit in place instead of
 *    floating away or snapping to garbage).
 */

const IDX = {
  NOSE: 0, EYE_L: 2, EYE_R: 5, EAR_L: 7, EAR_R: 8, MOUTH_L: 9, MOUTH_R: 10,
  SHOULDER_L: 11, SHOULDER_R: 12, ELBOW_L: 13, ELBOW_R: 14,
  WRIST_L: 15, WRIST_R: 16,
  HIP_L: 23, HIP_R: 24, KNEE_L: 25, KNEE_R: 26,
  ANKLE_L: 27, ANKLE_R: 28, FOOT_L: 31, FOOT_R: 32,
};

export { IDX };

export class BodyAlignment {
  constructor(smoothing = 0.42) {
    this.a = smoothing;
    this.state = new Array(33).fill(null).map(() => ({ x: 0, y: 0, vis: 0, init: false, age: 0 }));
    this.hasBody = false;
    this.bodyAge = 999999;
    this._rigCache = null;
  }

  update(frame, W, H, dt, ghost) {
    let anyVisible = false;
    if (frame && frame.pose) {
      const pose = frame.pose;
      for (let i = 0; i < 33 && i < pose.length; i++) {
        const p = pose[i];
        if (!p) continue;
        const nx = p[0] * W, ny = p[1] * H, vis = p[2] !== undefined ? p[2] : 1;
        const s = this.state[i];
        const visible = vis > 0.5;
        if (visible) anyVisible = true;

        if (!s.init) {
          s.x = nx; s.y = ny; s.init = true;
        } else if (visible) {
          // outlier rejection: ignore jumps bigger than 28% of the frame
          const jump = Math.hypot(nx - s.x, ny - s.y) > W * 0.28 + H * 0.28;
          if (jump) { s.x = nx; s.y = ny; }
          else {
            const k = 1 - this.a;
            s.x = this.a * s.x + k * nx;
            s.y = this.a * s.y + k * ny;
          }
        }
        // ghost fade: while tracking is lost the held point slowly sinks
        s.vis = visible ? Math.max(s.vis, 0.55) : Math.max(0, s.vis - dt * 0.25);
        s.age = visible ? 0 : s.age + dt;
      }
    } else {
      for (const s of this.state) {
        s.vis = Math.max(0, s.vis - dt * 0.4);
        s.age += dt;
      }
    }
    this.hasBody = anyVisible || this.state[IDX.SHOULDER_L].vis > 0.2;
    this.bodyAge = this.hasBody ? 0 : this.bodyAge + dt * 1000;
    this._rigCache = null;
  }

  pt(i) {
    const s = this.state[i];
    if (!s || !s.init) return null;
    return { x: s.x, y: s.y, vis: s.vis };
  }

  /** Build (and cache for the frame) the full drawing rig. */
  rig() {
    if (this._rigCache) return this._rigCache;
    const P = (i) => this.pt(i);
    const mid = (a, b) => a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, vis: Math.min(a.vis, b.vis) } : (a || b);
    const dist = (a, b) => a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;

    const shoulderL = P(IDX.SHOULDER_L), shoulderR = P(IDX.SHOULDER_R);
    const hipL = P(IDX.HIP_L), hipR = P(IDX.HIP_R);
    const elbowL = P(IDX.ELBOW_L), elbowR = P(IDX.ELBOW_R);
    const wristL = P(IDX.WRIST_L), wristR = P(IDX.WRIST_R);
    const kneeL = P(IDX.KNEE_L), kneeR = P(IDX.KNEE_R);
    const ankleL = P(IDX.ANKLE_L), ankleR = P(IDX.ANKLE_R);
    const footL = P(IDX.FOOT_L), footR = P(IDX.FOOT_R);
    const nose = P(IDX.NOSE);
    const eyeL = P(IDX.EYE_L), eyeR = P(IDX.EYE_R);
    const earL = P(IDX.EAR_L), earR = P(IDX.EAR_R);
    const mouthL = P(IDX.MOUTH_L), mouthR = P(IDX.MOUTH_R);

    const shMid = mid(shoulderL, shoulderR);
    const hipMid = mid(hipL, hipR);
    const chest = mid(shMid, hipMid);
    const chestUpper = shMid ? { x: shMid.x + (chest.x - shMid.x) * 0.36, y: shMid.y + (chest.y - shMid.y) * 0.36, vis: shMid.vis } : null;

    const shoulderW = dist(shoulderL, shoulderR);
    const torsoH = dist(shMid, hipMid);
    const unit = Math.max(24, shoulderW || torsoH * 0.7 || 90);  // suit thickness scale

    const limbW = unit * 0.155;        // arm thickness
    const legW = unit * 0.19;          // leg thickness
    const handR = unit * 0.13;
    const headR = dist(earL, earR) * 0.85 || unit * 0.34;

    // anchors the nanotech particles converge to
    const anchors = [nose, eyeL, eyeR, shoulderL, shoulderR, elbowL, elbowR,
      wristL, wristR, chestUpper, chest, hipL, hipR, kneeL, kneeR, ankleL, ankleR,
      shMid, hipMid, earL, earR]
      .filter((p) => p && p.vis > 0.25);

    this._rigCache = {
      hasBody: this.hasBody,
      P,
      nose, eyeL, eyeR, earL, earR, mouthL, mouthR,
      shoulderL, shoulderR, shMid,
      elbowL, elbowR, wristL, wristR,
      hipL, hipR, hipMid,
      kneeL, kneeR, ankleL, ankleR, footL, footR,
      chest, chestUpper,
      shoulderW, torsoH, unit,
      limbW, legW, handR, headR,
      anchors,
    };
    return this._rigCache;
  }
}

/** Small vector helpers shared by suit modules. */
export function lerpPt(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, vis: Math.min(a.vis || 1, b.vis || 1) };
}
export function norm(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l = Math.hypot(dx, dy) || 1;
  return { x: dx / l, y: dy / l };
}
export function perp(d) {
  return { x: -d.y, y: d.x };
}
