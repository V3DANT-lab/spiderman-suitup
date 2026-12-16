"""
Body tracking - MediaPipe Pose (hybrid backend).

Strategy: the legacy mp.solutions API ships with bundled models and works
fully offline; recent MediaPipe releases (>=0.10.35) removed it, so we then
use the Tasks API with model bundles downloaded once by models.py.
Both paths return the same interface: 33 smoothed [x, y, visibility]
landmarks in normalized display coordinates + a quality string.
"""

import numpy as np

from protocol import (
    POSE_LEFT_SHOULDER, POSE_RIGHT_SHOULDER, POSE_LEFT_HIP, POSE_RIGHT_HIP,
    POSE_LEFT_ELBOW, POSE_RIGHT_ELBOW, POSE_LEFT_WRIST, POSE_RIGHT_WRIST,
    POSE_LEFT_ANKLE, POSE_RIGHT_ANKLE,
)

KEY_POINTS = [
    POSE_LEFT_SHOULDER, POSE_RIGHT_SHOULDER, POSE_LEFT_HIP, POSE_RIGHT_HIP,
    POSE_LEFT_ELBOW, POSE_RIGHT_ELBOW, POSE_LEFT_WRIST, POSE_RIGHT_WRIST,
    POSE_LEFT_ANKLE, POSE_RIGHT_ANKLE,
]


def _to_np(landmarks, n=33):
    out = []
    for p in list(landmarks)[:n]:
        vis = getattr(p, "visibility", 1.0)
        out.append([float(p.x), float(p.y), float(vis) if vis else 1.0])
    return np.array(out, dtype=np.float32)


class _Smoother:
    """EMA smoothing + teleport rejection, shared by all trackers."""

    def __init__(self, alpha):
        self.alpha = alpha
        self.prev = None

    def __call__(self, raw):
        if self.prev is not None and self.prev.shape == raw.shape:
            sm = self.alpha * self.prev + (1 - self.alpha) * raw
            jump = np.linalg.norm(sm[:, :2] - self.prev[:, :2], axis=1) > 0.22
            sm[jump] = raw[jump]
        else:
            sm = raw
        self.prev = sm
        return sm


class PoseTracker:
    def __init__(self, model_complexity=0, smoothing=0.45, min_visibility=0.45):
        import mediapipe as mp
        self.min_visibility = min_visibility
        self.smoothing = smoothing
        self._smooth = _Smoother(smoothing)
        self._ts = 0

        sols = getattr(mp, "solutions", None)
        if sols is not None and hasattr(sols, "pose"):
            self._mode = "solutions"
            self._pose = sols.pose.Pose(
                static_image_mode=False,
                model_complexity=0,
                smooth_landmarks=True,
                enable_segmentation=False,
                min_detection_confidence=0.5,
                min_tracking_confidence=0.5,
            )
        else:
            self._mode = "tasks"
            from models import ensure_model
            from mediapipe.tasks import python as mp_python
            from mediapipe.tasks.python import vision
            opts = vision.PoseLandmarkerOptions(
                base_options=mp_python.BaseOptions(model_asset_path=ensure_model("pose")),
                running_mode=vision.RunningMode.VIDEO,
                num_poses=1,
                min_pose_detection_confidence=0.5,
                min_pose_presence_confidence=0.5,
                min_tracking_confidence=0.5,
                output_segmentation_masks=False,
            )
            self._landmarker = vision.PoseLandmarker.create_from_options(opts)
            self._mp_image_cls = mp.Image
            self._fmt = mp.ImageFormat.SRGB

    def set_complexity(self, complexity):
        # The lite model is the right choice for the target weak hardware;
        # switching bundles at runtime is not worth a re-init hiccup.
        return

    def _tick(self):
        import time
        ms = time.time_ns() // 1_000_000
        if ms <= self._ts:
            ms = self._ts + 1
        self._ts = ms
        return ms

    def process(self, frame_bgr):
        rgb = np.ascontiguousarray(frame_bgr[:, :, ::-1])
        if self._mode == "solutions":
            result = self._pose.process(rgb)
            if result.pose_landmarks is None:
                self._smooth.prev = None
                return None, "lost"
            raw = _to_np(result.pose_landmarks.landmark)
        else:
            mp_image = self._mp_image_cls(image_format=self._fmt, data=rgb)
            result = self._landmarker.detect_for_video(mp_image, self._tick())
            # attribute name differs across MediaPipe releases
            lms = getattr(result, "pose_landmarks", None) or getattr(result, "landmarks", None)
            if not lms:
                self._smooth.prev = None
                return None, "lost"
            raw = _to_np(lms[0])

        smooth = self._smooth(raw)
        vis = smooth[:, 2] >= self.min_visibility
        visible_count = int(vis[KEY_POINTS].sum())
        quality = "ok" if visible_count >= 8 else "partial" if visible_count >= 4 else "lost"
        out = [[round(float(x), 4), round(float(y), 4), round(float(v), 2)]
               for x, y, v in smooth]
        return out, quality

    def close(self):
        for attr in ("_pose", "_landmarker"):
            obj = getattr(self, attr, None)
            if obj:
                try:
                    obj.close()
                except Exception:
                    pass


def rig_metrics(landmarks):
    """Derive shoulder width / torso height from a 33-landmark list."""
    ls = landmarks[POSE_LEFT_SHOULDER]
    rs = landmarks[POSE_RIGHT_SHOULDER]
    lh = landmarks[POSE_LEFT_HIP]
    rh = landmarks[POSE_RIGHT_HIP]
    shoulder_w = float(np.hypot(ls[0] - rs[0], ls[1] - rs[1]))
    torso_h = float(np.hypot(
        (ls[1] + rs[1]) / 2 - (lh[1] + rh[1]) / 2,
        (ls[0] + rs[0]) / 2 - (lh[0] + rh[0]) / 2))
    return shoulder_w, torso_h
