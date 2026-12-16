"""
Demo mode: a fully synthetic "actor" that produces the same landmark and
video streams as the real trackers. Used when no webcam exists, when MediaPipe
cannot be initialized, or for testing on machines without a camera.

The actor loops a 14-second performance script:
  idle -> both arms raised (SUIT-UP) -> idle -> right arm point (WEB SHOOT)
  -> both palms open (PARTICLE BURST) -> right fist charge -> idle
"""

import math
import time

import cv2
import numpy as np

from protocol import mask_to_rle, POSE_NOSE

# 33 pose landmark slots we animate (the rest are synthesized around these)
NAME_TO_IDX = {
    "nose": 0, "eye_l": 2, "eye_r": 5, "ear_l": 7, "ear_r": 8,
    "mouth_l": 9, "mouth_r": 10,
    "shoulder_l": 11, "shoulder_r": 12, "elbow_l": 13, "elbow_r": 14,
    "wrist_l": 15, "wrist_r": 16,
    "hip_l": 23, "hip_r": 24, "knee_l": 25, "knee_r": 26,
    "ankle_l": 27, "ankle_r": 28, "foot_l": 31, "foot_r": 32,
}


class DemoSkeleton:
    LOOP = 14.0

    def __init__(self, width=640, height=480):
        self.w = width
        self.h = height
        self.t0 = time.time()
        self._fired = set()
        self._loop_n = -1
        self._last_charge_emit = 0.0

    # ------------------------------------------------------------ animation
    def _base(self):
        """Static standing skeleton in normalized coords (selfie-mirrored space)."""
        return {
            "nose":      (0.500, 0.170),
            "eye_l":     (0.478, 0.162), "eye_r": (0.522, 0.162),
            "ear_l":     (0.452, 0.172), "ear_r": (0.548, 0.172),
            "mouth_l":   (0.485, 0.196), "mouth_r": (0.515, 0.196),
            "shoulder_l": (0.425, 0.275), "shoulder_r": (0.575, 0.275),
            "elbow_l":   (0.390, 0.410), "elbow_r": (0.610, 0.410),
            "wrist_l":   (0.365, 0.530), "wrist_r": (0.635, 0.530),
            "hip_l":     (0.450, 0.510), "hip_r": (0.550, 0.510),
            "knee_l":    (0.445, 0.690), "knee_r": (0.555, 0.690),
            "ankle_l":   (0.443, 0.860), "ankle_r": (0.557, 0.860),
            "foot_l":    (0.465, 0.885), "foot_r": (0.580, 0.885),
        }

    @staticmethod
    def _lerp(a, b, t):
        t = max(0.0, min(1.0, t))
        return a + (b - a) * t

    def _pose_at(self, t):
        p = self._base()
        s = math.sin(t * 1.6) * 0.006           # breathing sway
        for k in ("nose", "eye_l", "eye_r", "ear_l", "ear_r", "mouth_l", "mouth_r",
                  "shoulder_l", "shoulder_r", "elbow_l", "elbow_r",
                  "wrist_l", "wrist_r", "hip_l", "hip_r", "knee_l", "knee_r",
                  "ankle_l", "ankle_r", "foot_l", "foot_r"):
            x, y = p[k]
            p[k] = (x + s, y + abs(s) * 0.6)

        def arm(side, elbow, wrist):
            p[f"elbow_{side}"] = elbow
            p[f"wrist_{side}"] = wrist

        # 0.0-2.0 idle | 2.0-3.2 raise | 3.2-6.2 hold | 6.2-7.2 lower
        if 2.0 <= t < 3.2:
            k = (t - 2.0) / 1.2
            arm("l", (self._lerp(0.390, 0.330, k), self._lerp(0.410, 0.185, k)),
                     (self._lerp(0.365, 0.330, k), self._lerp(0.530, 0.070, k)))
            arm("r", (self._lerp(0.610, 0.670, k), self._lerp(0.410, 0.185, k)),
                     (self._lerp(0.635, 0.670, k), self._lerp(0.530, 0.070, k)))
        elif 3.2 <= t < 6.2:
            arm("l", (0.330, 0.185), (0.330, 0.070))
            arm("r", (0.670, 0.185), (0.670, 0.070))
        elif 6.2 <= t < 7.2:
            k = 1.0 - (t - 6.2) / 1.0
            arm("l", (self._lerp(0.390, 0.330, k), self._lerp(0.410, 0.185, k)),
                     (self._lerp(0.365, 0.330, k), self._lerp(0.530, 0.070, k)))
            arm("r", (self._lerp(0.610, 0.670, k), self._lerp(0.410, 0.185, k)),
                     (self._lerp(0.635, 0.670, k), self._lerp(0.530, 0.070, k)))
        # 8.0-9.2 right arm points to the side (web shoot)
        elif 8.0 <= t < 9.2:
            k = min(1.0, (t - 8.0) / 0.5)
            arm("r", (0.660, 0.380), (self._lerp(0.635, 0.800, k), self._lerp(0.530, 0.300, k)))
        # 9.6-10.8 both palms open, spread wide (burst)
        elif 9.6 <= t < 10.8:
            arm("l", (0.330, 0.340), (0.230, 0.360))
            arm("r", (0.670, 0.340), (0.770, 0.360))
        # 11.2-12.6 right fist charges low
        elif 11.2 <= t < 12.6:
            arm("r", (0.640, 0.430), (0.620, 0.500))
        return p

    @staticmethod
    def _gesture_at(t):
        if 2.4 <= t < 6.0:
            return "suit_up", "open"
        if 8.4 <= t < 9.0:
            return "web_shoot", "point"
        if 9.9 <= t < 10.7:
            return "particle_burst", "open"
        if 11.4 <= t < 12.4:
            return "charge", "fist"
        return None, None

    # ------------------------------------------------------------ landmarks
    def landmarks(self):
        t = (time.time() - self.t0) % self.LOOP
        p = self._pose_at(t)
        lm = [[0.0, 0.0, 0.0] for _ in range(33)]
        # fill the animated set
        for name, idx in NAME_TO_IDX.items():
            x, y = p[name]
            lm[idx] = [round(x, 4), round(y, 4), 0.95]
        # synthesize remaining slots close to their parents
        extras = {
            1: ("eye_l", -0.008, 0.002), 3: ("eye_l", -0.010, 0.0),
            4: ("eye_r", 0.008, 0.002), 6: ("eye_r", 0.010, 0.0),
            17: ("wrist_l", -0.012, 0.01), 18: ("wrist_r", 0.012, 0.01),
            19: ("wrist_l", 0.010, 0.0), 20: ("wrist_r", -0.010, 0.0),
            21: ("wrist_l", 0.008, 0.02), 22: ("wrist_r", -0.008, 0.02),
            29: ("ankle_l", 0.0, 0.012), 30: ("ankle_r", 0.0, 0.012),
        }
        for idx, (parent, dx, dy) in extras.items():
            x, y = p[parent]
            lm[idx] = [round(x + dx, 4), round(y + dy, 4), 0.9]
        return lm, t

    def hands(self, t):
        lm, _ = self.landmarks()
        gname, gshape = self._gesture_at(t)
        out = []
        for side, wrist_idx in (("L", 15), ("R", 16)):
            wx, wy, _ = lm[wrist_idx]
            if gshape in ("point",) and side == "R":
                shape = "point"
            elif gshape in ("open",) or (gshape == "suit_up"):
                shape = "open"
            elif gshape == "charge" and side == "R":
                shape = "fist"
            else:
                shape = "open"
            out.append({
                "side": side,
                "pts": self._hand_pts(wx, wy, side, shape),
                "gesture": shape,
            })
        return out

    @staticmethod
    def _hand_pts(wx, wy, side, shape):
        s = -1.0 if side == "L" else 1.0
        pts = [[wx, wy]]
        if shape == "open":
            spread = [(0.028, 0.052), (0.036, 0.046), (0.040, 0.034), (0.038, 0.020)]
            tips = []
            for i, (dx, dy) in enumerate(spread):
                tips.append([wx + s * dx, wy - dy])
                pts.append([wx + s * dx * 0.4, wy - dy * 0.45])
                pts.append([wx + s * dx * 0.75, wy - dy * 0.8])
                pts.append(tips[-1])
            pts.append([wx + s * 0.055, wy + 0.010])   # thumb tip (4)
        elif shape == "fist":
            for dx, dy in [(0.014, -0.030), (0.016, -0.026), (0.014, -0.020), (0.011, -0.014)]:
                pts += [[wx + s * dx * 0.5, wy + dy * 0.6], [wx + s * dx * 0.6, wy + dy * 0.5],
                        [wx + s * dx * 0.55, wy + dy * 0.45], [wx + s * dx * 0.5, wy + dy * 0.4]]
            pts.append([wx + s * 0.020, wy + 0.008])
        elif shape == "point":
            pts += [[wx + s * 0.008, wy - 0.028], [wx + s * 0.010, wy - 0.052],
                    [wx + s * 0.012, wy - 0.075], [wx + s * 0.013, wy - 0.088]]
            for dx, dy in [(0.014, -0.012), (0.015, -0.008), (0.012, -0.004)]:
                pts += [[wx + s * dx * 0.6, wy + dy], [wx + s * dx * 0.65, wy + dy * 0.9],
                        [wx + s * dx * 0.6, wy + dy * 0.8], [wx + s * dx * 0.55, wy + dy * 0.7]]
            pts.append([wx + s * 0.020, wy + 0.006])
        else:
            for dx, dy in [(0.014, -0.030), (0.016, -0.026), (0.014, -0.020), (0.011, -0.014)]:
                pts += [[wx + s * dx * 0.5, wy + dy * 0.6], [wx + s * dx * 0.6, wy + dy * 0.5],
                        [wx + s * dx * 0.55, wy + dy * 0.45], [wx + s * dx * 0.5, wy + dy * 0.4]]
            pts.append([wx + s * 0.020, wy + 0.008])
        while len(pts) < 21:
            pts.append([wx, wy])
        return [[round(x, 4), round(y, 4)] for x, y in pts[:21]]

    # ------------------------------------------------------------ synthetic video
    def video_frame(self):
        lm, t = self.landmarks()
        frame = np.zeros((self.h, self.w, 3), dtype=np.uint8)
        # dark lab background
        top = np.array([16, 14, 20], dtype=np.float32)
        bottom = np.array([38, 30, 46], dtype=np.float32)
        grad = np.linspace(0, 1, self.h, dtype=np.float32)[:, None, None]
        frame[:] = (top[None, None, :] * (1 - grad) + bottom[None, None, :] * grad).astype(np.uint8)
        # faint grid
        for x in range(0, self.w, 48):
            cv2.line(frame, (x, 0), (x, self.h), (30, 34, 42), 1)
        for y in range(0, self.h, 48):
            cv2.line(frame, (0, y), (self.w, y), (30, 34, 42), 1)

        def pt(idx):
            x, y, _ = lm[idx]
            return int(x * self.w), int(y * self.h)

        # silhouette figure
        col = (58, 56, 64)
        segs = [(11, 13), (13, 15), (12, 14), (14, 16), (11, 12), (11, 23), (12, 24),
                (23, 24), (23, 25), (25, 27), (24, 26), (26, 28)]
        for a, b in segs:
            cv2.line(frame, pt(a), pt(b), col, 14, cv2.LINE_AA)
        cv2.circle(frame, pt(0), 26, col, -1, cv2.LINE_AA)
        cv2.circle(frame, pt(0), 26, (78, 76, 88), 2, cv2.LINE_AA)

        # scripted demo caption
        gname, _ = self._gesture_at(t)
        if gname:
            cv2.putText(frame, f"DEMO ACTOR: {gname.upper().replace('_', ' ')}",
                        (14, self.h - 14), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (120, 190, 255), 1, cv2.LINE_AA)
        else:
            cv2.putText(frame, "DEMO MODE - synthetic actor (no camera)",
                        (14, self.h - 14), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (120, 190, 255), 1, cv2.LINE_AA)
        ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 72])
        return buf.tobytes() if ok else None

    def seg_payload(self):
        lm, _ = self.landmarks()
        cx = (lm[11][0] + lm[12][0] + lm[23][0] + lm[24][0]) / 4
        cy = (lm[0][1] + lm[27][1]) / 2
        mask = cv2.ellipse(np.zeros((self.h, self.w), dtype=np.float32),
                           (int(cx * self.w), int(cy * self.h)),
                           (int(0.16 * self.w), int(0.42 * self.h)), 0, 0, 360, 1.0, -1)
        mask = cv2.GaussianBlur(mask, (31, 31), 0)
        payload = mask_to_rle(mask, 96, 72)
        import base64
        return {"w": 96, "h": 72, "rle": base64.b64encode(payload).decode("ascii")}

    # ------------------------------------------------------------ events
    # scripted one-shot gesture windows (start, end, name, hand)
    SCRIPT = [
        (2.6, 2.75, "suit_up", None),
        (8.5, 8.65, "web_shoot", "R"),
        (10.0, 10.15, "particle_burst", None),
        (12.35, 12.55, "charge_release", None),
    ]

    def events(self):
        """Scripted gesture/charge events aligned with the performance loop."""
        now = time.time()
        t = (now - self.t0) % self.LOOP
        loop_n = int((now - self.t0) / self.LOOP)
        if loop_n != self._loop_n:
            self._loop_n = loop_n
            self._fired.clear()
        ev = []
        gname, _ = self._gesture_at(t)
        if gname == "charge":
            frac = min(1.0, max(0.0, (t - 11.4) / 0.9))
            if now - self._last_charge_emit > 0.12:
                self._last_charge_emit = now
                ev.append({"type": "charge", "hand": "R", "value": round(frac, 2)})
        for start, end, name, hand in self.SCRIPT:
            tag = f"{name}:{loop_n}"
            if start <= t < end and tag not in self._fired:
                self._fired.add(tag)
                e = {"type": "gesture", "name": name}
                if hand:
                    e["hand"] = hand
                if name == "charge_release":
                    e["value"] = 1.0
                ev.append(e)
        return ev
