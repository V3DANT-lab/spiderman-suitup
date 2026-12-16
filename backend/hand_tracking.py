"""
Hand tracking + gesture recognition with MediaPipe Tasks HandLandmarker.

Per hand: 21 landmarks, handedness and a classified gesture. A stabilization
layer (N consecutive agreeing frames + per-gesture cooldowns) and a two-hand
state machine produce clean events for the client:

  open palm (held)            -> suit_up
  both wrists above shoulders -> suit_up
  closed fist (held)          -> charge energy (streamed via "charge" msgs)
  fist released with charge   -> charge_release
  pointing index (held)       -> web_shoot
  both open palms (held)      -> particle_burst
"""

import time

import numpy as np

from models import ensure_model  # noqa: F401  (used by the Tasks fallback path)
from protocol import G_SUIT_UP, G_WEB, G_BURST, G_CHARGE_RELEASE
from protocol import POSE_LEFT_WRIST, POSE_RIGHT_WRIST, POSE_LEFT_SHOULDER, POSE_RIGHT_SHOULDER

# MediaPipe hand landmark indices
WRIST = 0
THUMB_TIP = 4
INDEX_MCP = 5
INDEX_PIP = 6
INDEX_TIP = 8
MIDDLE_PIP = 10
MIDDLE_TIP = 12
RING_PIP = 13
RING_TIP = 16
PINKY_PIP = 17
PINKY_TIP = 20


class GestureEngine:
    STABILIZE_FRAMES = 4
    COOLDOWNS = {G_SUIT_UP: 4.0, G_WEB: 1.0, G_BURST: 2.5, G_CHARGE_RELEASE: 0.5}

    def __init__(self, gestures_enabled=True):
        self.gestures_enabled = gestures_enabled
        self.stable = {"L": None, "R": None}
        self._cand = {"L": None, "R": None}
        self._cand_count = {"L": 0, "R": 0}
        self._last_fire = {}
        self.charge = {"L": 0.0, "R": 0.0}
        self._charging = {"L": False, "R": False}
        self._last_charge_emit = 0.0
        self._hold = {}
        self._both_raised_hold = 0.0
        self._both_open_hold = 0.0
        self._last_t = time.time()

    # ------------------------------------------------------------- classify
    @staticmethod
    def classify(pts):
        """
        pts: 21 [x, y] normalized points for one hand.
        Returns "open" | "fist" | "point" | "other".
        Distance-based finger extension test (orientation tolerant).
        """
        try:
            def d(i, j):
                return ((pts[i][0] - pts[j][0]) ** 2 + (pts[i][1] - pts[j][1]) ** 2) ** 0.5

            palm = d(WRIST, INDEX_MCP) + 1e-6
            fingers = [
                d(INDEX_TIP, WRIST) > d(INDEX_PIP, WRIST) * 1.15,
                d(MIDDLE_TIP, WRIST) > d(MIDDLE_PIP, WRIST) * 1.15,
                d(RING_TIP, WRIST) > d(RING_PIP, WRIST) * 1.15,
                d(PINKY_TIP, WRIST) > d(PINKY_PIP, WRIST) * 1.15,
            ]
            thumb = d(THUMB_TIP, INDEX_MCP) > palm * 0.85
            extended = sum(fingers)
            if extended >= 4 or (extended == 3 and thumb):
                return "open"
            if extended == 0 and not thumb:
                return "fist"
            if fingers[0] and not fingers[1] and not fingers[2] and not fingers[3]:
                return "point"
            return "other"
        except (IndexError, TypeError):
            return "other"

    # -------------------------------------------------------------- helpers
    def _fire(self, name, events, now, extra=None):
        if now - self._last_fire.get(name, 0.0) >= self.COOLDOWNS.get(name, 1.0):
            self._last_fire[name] = now
            ev = {"type": "gesture", "name": name}
            if extra:
                ev.update(extra)
            events.append(ev)
            return True
        return False

    def _stabilize(self, side, gesture):
        if gesture == self.stable[side]:
            self._cand[side], self._cand_count[side] = None, 0
            return
        if gesture == self._cand[side]:
            self._cand_count[side] += 1
        else:
            self._cand[side] = gesture
            self._cand_count[side] = 1
        if self._cand_count[side] >= self.STABILIZE_FRAMES:
            self.stable[side] = gesture
            self._cand[side], self._cand_count[side] = None, 0

    # ---------------------------------------------------------------- update
    def update(self, hands, pose, now=None):
        """
        hands: list of {"side":"L"|"R", "pts":[[x,y]x21], "gesture":str}
        pose:  33 [x,y,vis] landmarks or None.
        Returns (events, charge_state) where charge_state = max charge [0..1].
        """
        now = now or time.time()
        dt = min(0.15, max(0.01, now - self._last_t))
        self._last_t = now
        events = []
        if not self.gestures_enabled:
            self.charge = {"L": 0.0, "R": 0.0}
            return events, 0.0

        by_side = {h["side"]: h for h in hands if h.get("pts")}

        # --- per-hand stabilization ---------------------------------------
        for side in ("L", "R"):
            h = by_side.get(side)
            self._stabilize(side, h["gesture"] if h else None)

        # --- fist charging --------------------------------------------------
        for side in ("L", "R"):
            h = by_side.get(side)
            if self.stable[side] == "fist" and h is not None:
                self._charging[side] = True
                self.charge[side] = min(1.0, self.charge[side] + dt / 1.6)
            else:
                if self._charging[side]:
                    value = self.charge[side]
                    self._charging[side] = False
                    self.charge[side] = 0.0
                    if value >= 0.45:
                        self._fire(G_CHARGE_RELEASE, events, now, {"value": round(value, 2)})
                else:
                    self.charge[side] = max(0.0, self.charge[side] - dt * 2.0)

        charge_now = max(self.charge.values())
        if charge_now > 0.02 and now - self._last_charge_emit > 0.12:
            self._last_charge_emit = now
            events.append({"type": "charge",
                           "hand": "L" if self.charge["L"] >= self.charge["R"] else "R",
                           "value": round(charge_now, 2)})

        # --- two-hand gestures ----------------------------------------------
        pose_ok = pose is not None and len(pose) > POSE_RIGHT_WRIST
        both_present = self.stable["L"] is not None and self.stable["R"] is not None

        if pose_ok and both_present:
            lw, rw = pose[POSE_LEFT_WRIST], pose[POSE_RIGHT_WRIST]
            ls, rs = pose[POSE_LEFT_SHOULDER], pose[POSE_RIGHT_SHOULDER]
            raised = (lw[1] < ls[1] - 0.02) and (rw[1] < rs[1] - 0.02) and \
                lw[2] > 0.4 and rw[2] > 0.4 and ls[2] > 0.4 and rs[2] > 0.4
            self._both_raised_hold = self._both_raised_hold + dt if raised else 0.0
            if self._both_raised_hold >= 0.45:
                self._fire(G_SUIT_UP, events, now)
        else:
            self._both_raised_hold = 0.0

        if both_present and self.stable["L"] == "open" and self.stable["R"] == "open":
            self._both_open_hold += dt
            if self._both_open_hold >= 0.6:
                self._fire(G_BURST, events, now)
                self._both_open_hold = -1.0  # extra guard besides cooldown
        else:
            self._both_open_hold = 0.0

        # --- single open palm / pointing --------------------------------------
        for side in ("L", "R"):
            g = self.stable[side]
            key = f"{side}:{g}"
            if g in ("open", "point"):
                self._hold[key] = self._hold.get(key, 0.0) + dt
            else:
                self._hold[key] = 0.0

        for side in ("L", "R"):
            g = self.stable[side]
            if g == "open" and self._hold.get(f"{side}:open", 0.0) >= 1.1:
                # Single open palm only (the other hand is not an open palm).
                other = self.stable["R" if side == "L" else "L"]
                if other != "open":
                    if self._fire(G_SUIT_UP, events, now):
                        self._hold[f"{side}:open"] = -2.0
            if g == "point" and self._hold.get(f"{side}:point", 0.0) >= 0.35:
                if self._fire(G_WEB, events, now, {"hand": side}):
                    self._hold[f"{side}:point"] = -0.3

        return events, charge_now


class HandTracker:
    def __init__(self, max_hands=2, min_detection=0.6, min_tracking=0.5):
        import mediapipe as mp
        self._ts = 0

        sols = getattr(mp, "solutions", None)
        if sols is not None and hasattr(sols, "hands"):
            self._mode = "solutions"
            self._hands = sols.hands.Hands(
                static_image_mode=False,
                max_num_hands=max_hands,
                model_complexity=0,
                min_detection_confidence=min_detection,
                min_tracking_confidence=min_tracking,
            )
        else:
            self._mode = "tasks"
            from models import ensure_model
            from mediapipe.tasks import python as mp_python
            from mediapipe.tasks.python import vision
            opts = vision.HandLandmarkerOptions(
                base_options=mp_python.BaseOptions(model_asset_path=ensure_model("hands")),
                running_mode=vision.RunningMode.VIDEO,
                num_hands=max_hands,
                min_hand_detection_confidence=min_detection,
                min_hand_presence_confidence=0.5,
                min_tracking_confidence=min_tracking,
            )
            self._landmarker = vision.HandLandmarker.create_from_options(opts)
            self._mp_image_cls = mp.Image
            self._fmt = mp.ImageFormat.SRGB

        self.engine = GestureEngine()

    def _tick(self):
        ms = time.time_ns() // 1_000_000
        if ms <= self._ts:
            ms = self._ts + 1
        self._ts = ms
        return ms

    def process(self, frame_bgr):
        """
        Returns list of {"side", "pts" (21 [x,y] rounded), "gesture"}.
        Side labels assume a mirrored (selfie) input, which is what camera.py
        feeds us, so they match the user's real hands.
        """
        rgb = frame_bgr[:, :, ::-1]
        if self._mode == "solutions":
            result = self._hands.process(rgb)
            raw = []
            if result.multi_hand_landmarks:
                for lm, handed in zip(result.multi_hand_landmarks,
                                      result.multi_handedness or []):
                    label = handed.classification[0].label if handed else "Right"
                    pts = [[p.x, p.y] for p in lm.landmark[:21]]
                    raw.append((label, pts))
        else:
            mp_image = self._mp_image_cls(image_format=self._fmt,
                                          data=np.ascontiguousarray(rgb))
            result = self._landmarker.detect_for_video(mp_image, self._tick())
            raw = []
            hlm = getattr(result, "hand_landmarks", None)
            if hlm:
                for i, lm in enumerate(hlm):
                    label = "Right"
                    if result.handedness and i < len(result.handedness):
                        label = result.handedness[i][0].category_name or "Right"
                    pts = [[p.x, p.y] for p in lm[:21]]
                    raw.append((label, pts))

        out = []
        for label, pts in raw:
            side = "L" if label == "Left" else "R"
            rpts = [[round(float(x), 4), round(float(y), 4)] for x, y in pts]
            out.append({"side": side, "pts": rpts, "gesture": GestureEngine.classify(rpts)})
        return out

    def close(self):
        for attr in ("_hands", "_landmarker"):
            obj = getattr(self, attr, None)
            if obj:
                try:
                    obj.close()
                except Exception:
                    pass
