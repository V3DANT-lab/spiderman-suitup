"""
Webcam capture with friendly error reporting.

Opens the camera once and keeps ownership for the whole session (the browser
receives preview frames over WebSocket, so the device is never opened twice).
"""

import time

import cv2
import numpy as np


class CameraError(Exception):
    """Raised with a human-friendly message when the camera cannot be used."""

    def __init__(self, message, hint=""):
        super().__init__(message)
        self.hint = hint


class Camera:
    def __init__(self, index=0, width=640, height=480, target_fps=24.0):
        self.index = index
        self.width = width
        self.height = height
        self.target_fps = target_fps
        self.cap = None
        self._last_read = 0.0

    # ------------------------------------------------------------------ open
    def open(self):
        hints = (
            "Checklist:\n"
            "  1. Close every other app using the webcam (browser tabs, Zoom, Cheese, Skype).\n"
            "  2. Check permissions: ls -l /dev/video*  (you may need: sudo usermod -aG video $USER, then re-login).\n"
            "  3. Try another index: python backend/main.py --camera 1\n"
            "  4. No webcam at all? Run the built-in demo: python backend/main.py --demo"
        )
        backends = [cv2.CAP_V4L2, cv2.CAP_ANY] if hasattr(cv2, "CAP_V4L2") else [cv2.CAP_ANY]
        last_err = None
        for backend in backends:
            try:
                cap = cv2.VideoCapture(self.index, backend)
                if cap.isOpened():
                    # MJPG transfer keeps cheap USB webcams fast on weak CPUs.
                    cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
                    cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
                    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)
                    cap.set(cv2.CAP_PROP_FPS, self.target_fps)
                    cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                    # Warm-up: some drivers report success but return black frames.
                    ok = False
                    for _ in range(12):
                        ok, _frame = cap.read()
                        if ok and _frame is not None:
                            break
                        time.sleep(0.05)
                    if ok:
                        self.cap = cap
                        return
                    last_err = "device opened but produced no frames"
                    cap.release()
                else:
                    last_err = "device could not be opened"
            except Exception as exc:  # pragma: no cover - driver specific
                last_err = str(exc)
        raise CameraError(
            f"No usable camera found at index {self.index} ({last_err}).", hints
        )

    # ------------------------------------------------------------------ read
    def read(self):
        """Return the newest BGR frame (already flipped to selfie view) or None."""
        if self.cap is None:
            return None
        ok, frame = self.cap.read()
        if not ok or frame is None:
            return None
        # Selfie mirror: flip once here. Landmark coords returned by MediaPipe
        # are then already aligned with what the user sees in the browser.
        return cv2.flip(frame, 1)

    def apply_resolution(self, width, height):
        """Re-open the device at a new resolution (used for optional 720p)."""
        self.release()
        self.width, self.height = int(width), int(height)
        self.open()

    @property
    def resolution(self):
        return (self.width, self.height)

    # ---------------------------------------------------------------- close
    def release(self):
        if self.cap is not None:
            try:
                self.cap.release()
            except Exception:
                pass
            self.cap = None


def ensure_opencv():
    try:
        import cv2  # noqa: F401
        import numpy  # noqa: F401
    except ImportError as exc:
        raise CameraError(
            "Missing dependency: OpenCV / NumPy.",
            "Install with:  pip install -r requirements.txt\n"
            "On minimal Linux images you may also need:  sudo apt install libgl1 libglib2.0-0",
        ) from exc


def test_frame_ok(frame):
    """Cheap sanity check that a frame is not black (sensor covered / driver bug)."""
    if frame is None:
        return False
    return float(np.mean(frame)) > 2.0
