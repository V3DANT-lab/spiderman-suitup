"""
Shared protocol constants and small helpers for the Spider-Man Suit-Up backend.

Wire protocol (WebSocket, ws://127.0.0.1:<port>):

Server -> Client
  text   JSON messages:
    {"type":"hello", "demo":bool, "width":int, "height":int, "mediapipe":bool,
     "backend_fps":float, "version":"1.0.0"}
    {"type":"frame", "t":ms, "fps":float,
     "pose": [[x,y,vis] x33] | null,
     "face": [x0,y0,x1,y1,... x468] | null,      # flat, normalized, display space
     "hands":[{"side":"L"|"R","gesture":str,"pts":[x0,y0,... x21]}],
     "seg": {"w":int,"h":int,"rle":"<b64>"} | null,
     "tracking":"ok"|"partial"|"lost"}
    {"type":"gesture", "name":str}                # stabilized gesture event
    {"type":"charge",  "hand":"L"|"R", "value":0..1}
    {"type":"status",  "tracking":str, "fps":float, "note":str}
    {"type":"error",   "code":str, "message":str}
    {"type":"pong",    "t":ms}
  binary messages:
    0x01 + JPEG bytes  -> camera preview frame (already mirrored, display space)

Client -> Server
  {"type":"config", "quality":"low"|"medium"|"high", "resolution":"640x480"|"1280x720",
   "seg":bool, "gestures":bool, "face_every":int, "mirror":bool}
  {"type":"ping", "t":ms}

All landmark coordinates are normalized [0..1] in DISPLAY space (already
mirrored like a selfie view), so the browser can paint them directly on top
of the preview frame without any extra transformation.
"""

VERSION = "1.0.0"

# MediaPipe Pose landmark indices (33 points)
POSE_NOSE = 0
POSE_LEFT_EYE = 2
POSE_RIGHT_EYE = 5
POSE_LEFT_EAR = 7
POSE_RIGHT_EAR = 8
POSE_MOUTH_LEFT = 9
POSE_MOUTH_RIGHT = 10
POSE_LEFT_SHOULDER = 11
POSE_RIGHT_SHOULDER = 12
POSE_LEFT_ELBOW = 13
POSE_RIGHT_ELBOW = 14
POSE_LEFT_WRIST = 15
POSE_RIGHT_WRIST = 16
POSE_LEFT_HIP = 23
POSE_RIGHT_HIP = 24
POSE_LEFT_KNEE = 25
POSE_RIGHT_KNEE = 26
POSE_LEFT_ANKLE = 27
POSE_RIGHT_ANKLE = 28
POSE_LEFT_FOOT = 31
POSE_RIGHT_FOOT = 32

# Gesture names fired to the client
G_SUIT_UP = "suit_up"
G_WEB = "web_shoot"
G_BURST = "particle_burst"
G_CHARGE_RELEASE = "charge_release"


class LatestSlot:
    """Thread-safe single-slot storage: readers always get the newest item."""

    def __init__(self):
        import threading
        self._lock = threading.Lock()
        self._item = None
        self._version = 0

    def set(self, item):
        with self._lock:
            self._item = item
            self._version += 1

    def get(self):
        with self._lock:
            return self._item, self._version

    def version(self):
        with self._lock:
            return self._version


def rle_encode(bits):
    """RLE-encode a bytes-like object of 0/1 values -> bytes([count, value], ...)."""
    raw = bytes(bits)
    if not raw:
        return b""
    out = bytearray()
    prev = raw[0] & 1
    count = 0
    for b in raw:
        v = b & 1
        if v == prev and count < 255:
            count += 1
        else:
            out.append(count)
            out.append(prev)
            prev = v
            count = 1
    out.append(count)
    out.append(prev)
    return bytes(out)


def mask_to_rle(mask, out_w=96, out_h=72):
    """Downsample a float mask [0..1] to a binary RLE payload for the client."""
    import cv2
    import numpy as np
    small = cv2.resize(mask, (out_w, out_h), interpolation=cv2.INTER_AREA)
    bits = (small > 0.5).astype(np.uint8).flatten()
    return rle_encode(bits)
