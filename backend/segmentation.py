"""
Person/background separation - MediaPipe Selfie Segmentation (hybrid:
solutions API when available, Tasks ImageSegmenter with auto-downloaded
model bundle otherwise).

The mask is downsampled to a tiny binary bitmap, RLE-compressed and sent to
the browser, which uses it to cut a "hole" in the dark cinematic background
layer so the user stays bright while the room behind them darkens.
"""

import time

import numpy as np

from protocol import mask_to_rle


class Segmenter:
    def __init__(self, out_w=96, out_h=72):
        import mediapipe as mp
        self._ts = 0
        self.out_w = out_w
        self.out_h = out_h

        sols = getattr(mp, "solutions", None)
        if sols is not None and hasattr(sols, "selfie_segmentation"):
            self._mode = "solutions"
            self._seg = sols.selfie_segmentation.SelfieSegmentation(model_selection=0)
        else:
            self._mode = "tasks"
            from models import ensure_model
            from mediapipe.tasks import python as mp_python
            from mediapipe.tasks.python import vision
            opts = vision.ImageSegmenterOptions(
                base_options=mp_python.BaseOptions(model_asset_path=ensure_model("seg")),
                running_mode=vision.RunningMode.VIDEO,
                output_category_mask=True,
                output_confidence_masks=False,
            )
            self._segmenter = vision.ImageSegmenter.create_from_options(opts)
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
        Returns {"w","h","rle"(b64)} or None.
        rle decodes row-major: 1 = person, 0 = background.
        """
        rgb = frame_bgr[:, :, ::-1]
        if self._mode == "solutions":
            result = self._seg.process(rgb)
            if result.segmentation_mask is None:
                return None
            person = (result.segmentation_mask > 0.5).astype(np.float32)
        else:
            mp_image = self._mp_image_cls(image_format=self._fmt,
                                          data=np.ascontiguousarray(rgb))
            result = self._segmenter.segment_for_video(mp_image, self._tick())
            cmask = getattr(result, "category_mask", None)
            if cmask is None:
                return None
            # category 0 = background, 1 = person (selfie segmenter)
            person = (cmask.numpy_view() > 0).astype(np.float32)

        payload = mask_to_rle(person, self.out_w, self.out_h)
        if not payload:
            return None
        import base64
        return {"w": self.out_w, "h": self.out_h,
                "rle": base64.b64encode(payload).decode("ascii")}

    def close(self):
        for attr in ("_seg", "_segmenter"):
            obj = getattr(self, attr, None)
            if obj:
                try:
                    obj.close()
                except Exception:
                    pass
