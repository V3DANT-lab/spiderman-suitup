"""
Spider-Man Suit-Up AR - backend entry point.

Wires together: camera capture, MediaPipe tracking (pose / face / hands /
segmentation), gesture recognition, the WebSocket hub and a tiny static HTTP
server for the frontend.

Usage:
  python backend/main.py                  # real webcam mode
  python backend/main.py --demo           # synthetic actor, no camera needed
  python backend/main.py --camera 1       # second webcam
  python backend/main.py --resolution 1280x720 --target-fps 20

Run `run.sh` for the one-command launcher (creates a venv automatically).
"""

import argparse
import asyncio
import os
import sys
import threading
import time
import webbrowser

# Make "python backend/main.py" work from any cwd.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cv2

from camera import Camera, CameraError, ensure_opencv
from protocol import VERSION
from websocket_server import Hub, Config, StaticServer

GREEN = "\033[92m"
YELLOW = "\033[93m"
RED = "\033[91m"
CYAN = "\033[96m"
ENDC = "\033[0m"

BANNER = r"""
  ____  _    _   _  ____  _  _     ____  _   _  _   _  _  _   ___
 / ___|| |__| | / \|  _ \| \| |   / __|| | | || \ | || |/ \ / _ \
 \___ \|  U  || | || | | |  U |  ( (_ _| | | ||  \| ||  U  | | | |
  ___) | \  / | |_| | |_| | \  |  \__ \| |_| || |\  || \  | |_| |
 |____/|_|\/\_|____/|____/|_|\_|  |___/ \___/ |_| \_||_| \_|\___/
          REAL-TIME SUIT-UP AR   |   backend v{v}
"""


class Pipeline:
    """CV loop: camera -> trackers -> slots + events. Runs in its own thread."""

    def __init__(self, args, hub, config):
        self.args = args
        self.hub = hub
        self.config = config
        self.running = threading.Event()
        self.running.set()
        self.proc_fps = 0.0
        self._pose = None
        self._face = None
        self._hands = None
        self._seg = None
        self._frame_count = 0
        self._adaptive_ema = 0.0
        self.cam = None

    # ------------------------------------------------------------------ run
    def run(self):
        args = self.args

        if args.demo:
            from demo_skeleton import DemoSkeleton
            actor = DemoSkeleton(args.width, args.height)
            self.hub.demo_mode = True
            print(f"{YELLOW}[demo] synthetic actor mode - no webcam needed{ENDC}")
        else:
            self.cam = Camera(args.camera, args.width, args.height, args.target_fps)
            try:
                self.cam.open()
            except CameraError as exc:
                print(f"{RED}[camera] {exc}{ENDC}\n{exc.hint}")
                self._broadcast_safe({"type": "error", "code": "camera",
                                      "message": str(exc),
                                      "hint": "Start demo mode: python backend/main.py --demo"})
                self.running.clear()
                return
            print(f"{GREEN}[camera] opened device {args.camera} at "
                  f"{self.cam.resolution[0]}x{self.cam.resolution[1]}{ENDC}")

        # ---------------- MediaPipe init (graceful) ----------------
        mediapipe_ok = True
        if not args.demo:
            try:
                from pose_tracking import PoseTracker
                from face_tracking import FaceTracker
                from hand_tracking import HandTracker
                from segmentation import Segmenter
                self._pose = PoseTracker(model_complexity=self.config.complexity)
                self._face = FaceTracker(refine_landmarks=True)
                self._hands = HandTracker()
                self._seg = Segmenter()
            except Exception as exc:
                mediapipe_ok = False
                print(f"{RED}[mediapipe] init failed: {exc!r}{ENDC}")
                print("  Fix   : pip install -r requirements.txt")
                print("  Note  : the first run downloads MediaPipe model bundles (~17 MB once).")
                print("          Models land in backend/models/ and are reused offline afterwards.")
                print("  Or try: python backend/main.py --demo")
                self._broadcast_safe({"type": "error", "code": "mediapipe",
                                      "message": "MediaPipe failed to initialize. Tracking disabled.",
                                      "hint": "pip install -r requirements.txt, or run with --demo"})
        self.hub.mediapipe_ok = mediapipe_ok

        target_dt = 1.0 / args.target_fps
        proc_times = []
        last_status = 0.0
        quality = "lost"
        lm, face, hands, seg, events = None, None, [], None, []

        while self.running.is_set():
            t0 = time.time()
            clients = self.hub.client_count()

            if args.demo:
                jpeg = actor.video_frame()
                lm, t = actor.landmarks()
                hands = actor.hands(t)
                face = None
                seg = actor.seg_payload() if (self.config.seg_enabled and self._frame_count % 2 == 0) else None
                events = actor.events()
                quality = "ok"
                if clients > 0 and jpeg is not None:
                    self.hub.jpeg_slot.set(jpeg)
            else:
                frame = self.cam.read()
                if frame is None:
                    self._handle_camera_glitch()
                    continue

                jpeg = None
                if clients > 0:
                    ok, buf = cv2.imencode(
                        ".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, self.config.jpeg_quality])
                    jpeg = buf.tobytes() if ok else None
                if jpeg is not None:
                    self.hub.jpeg_slot.set(jpeg)

                face, seg, hands, events, lm = None, None, [], [], None
                quality = "lost"

                if clients > 0 and mediapipe_ok:
                    scale = self.config.process_scale
                    small = frame
                    if scale < 0.99:
                        small = cv2.resize(
                            frame,
                            (max(64, int(frame.shape[1] * scale)), max(48, int(frame.shape[0] * scale))),
                            interpolation=cv2.INTER_AREA)

                    fc = self._frame_count
                    if self._pose:
                        lm, quality = self._pose.process(small)
                    if self._hands and fc % self.config.hands_every == 0:
                        hands = self._hands.process(small)
                        if self.config.gestures_enabled and self._hands.engine:
                            ev, _ = self._hands.engine.update(hands, lm)
                            events.extend(ev)
                    if self._face and lm and fc % self.config.face_every == 0:
                        face = self._face.process(small)
                    if self._seg and self.config.seg_enabled and self.config.seg_every > 0 \
                            and fc % self.config.seg_every == 0:
                        seg = self._seg.process(small)

                    # Adaptive skip: if the CPU cannot keep up, thin out the
                    # expensive trackers instead of dropping the whole loop.
                    proc_t = time.time() - t0
                    self._adaptive_ema = 0.9 * self._adaptive_ema + 0.1 * proc_t
                    if self._adaptive_ema > 0.055 and self.config.face_every < 4:
                        self.config.face_every += 1
                        if self.config.seg_every > 0 and self.config.seg_every < 6:
                            self.config.seg_every += 1
                    elif self._adaptive_ema < 0.030 and self.config.face_every > self._base_face_every():
                        self.config.face_every -= 1

            self._frame_count += 1

            if clients > 0:
                snap = {
                    "type": "frame", "t": int(time.time() * 1000),
                    "fps": round(self.proc_fps, 1),
                    "pose": lm, "face": face, "hands": hands, "seg": seg,
                    "tracking": quality,
                }
                self.hub.frame_slot.set(snap)
                for ev in events:
                    # broadcast so every connected client sees gestures;
                    # the shared event_queue would deliver each event to
                    # only one (random) client.
                    self._broadcast_safe(ev)

            self.proc_fps = 1.0 / max(1e-3, time.time() - t0)
            elapsed = time.time() - t0
            if target_dt - elapsed > 0:
                time.sleep(target_dt - elapsed)

            if time.time() - last_status > 2.0:
                last_status = time.time()
                self._broadcast_safe({"type": "status", "tracking": quality,
                                      "fps": round(self.proc_fps, 1)})

    def _base_face_every(self):
        preset = Config.QUALITY_PRESETS.get(self.config.quality, {})
        return preset.get("face_every", 2)

    def _broadcast_safe(self, message):
        if self.hub.loop:
            asyncio.run_coroutine_threadsafe(self.hub.broadcast(message), self.hub.loop)

    # ------------------------------------------------------------- config
    def apply_client_config(self, msg):
        quality_changed, resolution = self.config.handle(msg)
        if quality_changed and self._pose:
            try:
                self._pose.set_complexity(self.config.complexity)
                print(f"[config] quality -> {quality_changed}")
            except Exception as exc:
                print(f"[config] complexity switch failed: {exc!r}")
        if resolution and self.cam:
            try:
                self.cam.apply_resolution(*resolution)
                print(f"[config] camera resolution -> {resolution[0]}x{resolution[1]}")
            except CameraError as exc:
                print(f"[config] resolution switch failed: {exc}")
                self._broadcast_safe({"type": "error", "code": "resolution",
                                      "message": f"Could not switch camera to {resolution[0]}x{resolution[1]}."})

    # ---------------------------------------------------------- recovery
    def _handle_camera_glitch(self):
        print(f"{YELLOW}[camera] frame read failed - attempting recovery{ENDC}")
        self._broadcast_safe({"type": "error", "code": "camera_lost",
                              "message": "Camera signal lost. Trying to reconnect..."})
        for _ in range(3):
            time.sleep(0.7)
            try:
                self.cam.release()
                self.cam.open()
                if self.cam.read() is not None:
                    print(f"{GREEN}[camera] recovered{ENDC}")
                    return
            except CameraError:
                pass
        self._broadcast_safe({"type": "error", "code": "camera_dead",
                              "message": "Camera lost permanently. Restart the app (run.sh)."})
        self.running.clear()

    def stop(self):
        self.running.clear()
        if self.cam:
            self.cam.release()
        for tracker in (self._pose, self._face, self._hands, self._seg):
            if tracker:
                try:
                    tracker.close()
                except Exception:
                    pass


async def amain(args):
    hub = Hub(args.ws_host, args.ws_port)
    config = Config()
    hub.attach_loop(asyncio.get_running_loop())

    static = StaticServer(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "frontend"),
                          args.http_host, args.http_port)

    hub.demo_mode = args.demo
    hub.width, hub.height = args.width, args.height

    pipeline = Pipeline(args, hub, config)
    hub.on_client_message = lambda msg: pipeline.apply_client_config(msg) \
        if isinstance(msg, dict) and msg.get("type") == "config" else None

    cv_thread = threading.Thread(target=pipeline.run, daemon=True, name="cv")

    await hub.serve()
    static.start()
    cv_thread.start()

    if not args.no_browser:
        threading.Timer(1.2, lambda: webbrowser.open(f"http://{args.http_host}:{args.http_port}/")).start()

    url = f"http://{args.http_host}:{args.http_port}/"
    print(f"{CYAN}Backend online. If the browser did not open automatically, visit: {url}{ENDC}")
    print("Press Ctrl+C to stop.")

    try:
        await asyncio.Event().wait()
    finally:
        pipeline.stop()
        await hub.close()
        static.stop()


def parse_args():
    p = argparse.ArgumentParser(description="Spider-Man Suit-Up AR backend")
    p.add_argument("--demo", action="store_true", help="synthetic actor, no webcam required")
    p.add_argument("--camera", type=int, default=0, help="camera index (default 0)")
    p.add_argument("--width", type=int, default=640)
    p.add_argument("--height", type=int, default=480)
    p.add_argument("--resolution", default=None, help="e.g. 1280x720 (optional 720p)")
    p.add_argument("--target-fps", type=float, default=24.0, help="CV loop cap (default 24)")
    p.add_argument("--ws-host", default="127.0.0.1")
    p.add_argument("--ws-port", type=int, default=8765)
    p.add_argument("--http-host", default="127.0.0.1")
    p.add_argument("--http-port", type=int, default=8000)
    p.add_argument("--jpeg-quality", type=int, default=72)
    p.add_argument("--no-browser", action="store_true", help="do not auto-open the browser")
    return p.parse_args()


def main():
    print(BANNER.format(v=VERSION))
    args = parse_args()
    if args.resolution:
        w, h = (int(v) for v in args.resolution.split("x"))
        args.width, args.height = w, h
    ensure_opencv()
    try:
        asyncio.run(amain(args))
    except KeyboardInterrupt:
        print("\nBye. The suit disassembles... for now.")


if __name__ == "__main__":
    main()
