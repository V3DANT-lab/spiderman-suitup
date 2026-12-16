"""
Face alignment - MediaPipe Face Mesh (hybrid: solutions API when available,
Tasks API with auto-downloaded model bundle otherwise).

Sends 468 (x, y) points as a flat list (compact wire format). The browser
uses the well-known landmark groups (face oval, eye contours, brows, iris)
to paint the Spider-Man mask aligned to the user's real face.
"""

import time

import numpy as np

from pose_tracking import _Smoother

FACEMESH_POINTS = 468


class FaceTracker:
    def __init__(self, refine_landmarks=True, max_faces=1):
        import mediapipe as mp
        self._smooth = _Smoother(0.5)
        self._ts = 0

        sols = getattr(mp, "solutions", None)
        if sols is not None and hasattr(sols, "face_mesh"):
            self._mode = "solutions"
            self._mesh = sols.face_mesh.FaceMesh(
                static_image_mode=False,
                max_num_faces=max_faces,
                refine_landmarks=refine_landmarks,  # adds iris points
                min_detection_confidence=0.5,
                min_tracking_confidence=0.5,
            )
        else:
            self._mode = "tasks"
            from models import ensure_model
            from mediapipe.tasks import python as mp_python
            from mediapipe.tasks.python import vision
            opts = vision.FaceLandmarkerOptions(
                base_options=mp_python.BaseOptions(model_asset_path=ensure_model("face")),
                running_mode=vision.RunningMode.VIDEO,
                num_faces=max_faces,
                min_face_detection_confidence=0.5,
                min_face_presence_confidence=0.5,
                min_tracking_confidence=0.5,
                output_face_blendshapes=False,
            )
            self._landmarker = vision.FaceLandmarker.create_from_options(opts)
            self._mp_image_cls = mp.Image
            self._fmt = mp.ImageFormat.SRGB

    def _tick(self):
        ms = time.time_ns() // 1_000_000
        if ms <= self._ts:
            ms = self._ts + 1
        self._ts = ms
        return ms

    def process(self, frame_bgr):
        """
        Returns a flat [x0, y0, x1, y1, ...] list (normalized display coords,
        rounded) or None.
        """
        rgb = np.ascontiguousarray(frame_bgr[:, :, ::-1])
        if self._mode == "solutions":
            result = self._mesh.process(rgb)
            if not result.multi_face_landmarks:
                self._smooth.prev = None
                return None
            lm = result.multi_face_landmarks[0].landmark
        else:
            mp_image = self._mp_image_cls(image_format=self._fmt, data=rgb)
            result = self._landmarker.detect_for_video(mp_image, self._tick())
            fl = getattr(result, "face_landmarks", None)
            if not fl:
                self._smooth.prev = None
                return None
            lm = fl[0]

        n = min(FACEMESH_POINTS, len(lm))
        raw = np.array([[lm[i].x, lm[i].y] for i in range(n)], dtype=np.float32)
        smooth = self._smooth(raw)
        return [round(float(v), 4) for v in smooth.flatten()]

    def close(self):
        for attr in ("_mesh", "_landmarker"):
            obj = getattr(self, attr, None)
            if obj:
                try:
                    obj.close()
                except Exception:
                    pass
