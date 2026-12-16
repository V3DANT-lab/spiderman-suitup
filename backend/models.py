"""
MediaPipe Tasks model management.

The modern MediaPipe "Tasks" API requires model bundles (.task / .tflite).
They are downloaded once from Google's official model storage into
backend/models/ and reused forever after (fully offline afterwards).

Set SPIDEROS_MODELS_DIR to override the storage directory.
"""

import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))

MODELS = {
    "pose": {
        "file": "pose_landmarker_lite.task",
        "url": "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
        "size_mb": 5.6,
    },
    "face": {
        "file": "face_landmarker.task",
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "size_mb": 3.7,
    },
    "hands": {
        "file": "hand_landmarker.task",
        "url": "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        "size_mb": 7.8,
    },
    "seg": {
        "file": "selfie_segmenter.tflite",
        "url": "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite",
        "size_mb": 0.25,
    },
}


def models_dir():
    d = os.environ.get("SPIDEROS_MODELS_DIR") or os.path.join(HERE, "models")
    os.makedirs(d, exist_ok=True)
    return d


def model_path(key):
    return os.path.join(models_dir(), MODELS[key]["file"])


def ensure_model(key, quiet=False):
    """Return the local path, downloading once if needed. Raises on failure."""
    info = MODELS[key]
    path = model_path(key)
    if os.path.exists(path) and os.path.getsize(path) > 1024:
        return path
    url = info["url"]
    if not quiet:
        print(f"[models] downloading {info['file']} (~{info['size_mb']} MB, one-time)...")
    tmp = path + ".part"
    try:
        urllib.request.urlretrieve(url, tmp)
        os.replace(tmp, path)
    except Exception as exc:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass
        raise RuntimeError(
            f"Could not download {info['file']}: {exc}\n"
            f"  Manual fix: download {url}\n"
            f"  and place it at {path}"
        ) from exc
    if not quiet:
        print(f"[models] {info['file']} ready")
    return path


def preflight_all():
    """Download everything up front (used at startup for clearer progress)."""
    for key in MODELS:
        ensure_model(key)


if __name__ == "__main__":
    try:
        preflight_all()
        print("All models ready in", models_dir())
    except RuntimeError as exc:
        print(exc, file=sys.stderr)
        sys.exit(1)
