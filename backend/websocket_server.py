"""
WebSocket hub: streams landmarks + JPEG preview frames to connected browsers.

A dedicated CV thread writes results into LatestSlot objects; one sender task
per client pulls the newest state ~26 times a second and pushes it out. This
decouples tracking speed from client speed and never queues stale frames.
"""

import asyncio
import json
import threading

import websockets

from protocol import LatestSlot, VERSION


class Hub:
    def __init__(self, host="127.0.0.1", port=8765):
        self.host = host
        self.port = port
        self.clients = set()
        self.lock = threading.Lock()
        # filled by the CV thread
        self.frame_slot = LatestSlot()       # landmark snapshots
        self.jpeg_slot = LatestSlot()        # preview JPEG bytes
        self.event_queue = asyncio.Queue()   # gesture / charge / status events
        self.loop = None
        self.server = None
        self.on_client_message = None        # set by main.py
        self.demo_mode = False
        self.mediapipe_ok = True
        self.width, self.height = 640, 480

    # ------------------------------------------------------------- bridging
    def attach_loop(self, loop):
        self.loop = loop

    def push_event_threadsafe(self, event):
        """Called from the CV thread."""
        if self.loop is not None:
            asyncio.run_coroutine_threadsafe(self.event_queue.put(event), self.loop)

    def client_count(self):
        with self.lock:
            return len(self.clients)

    # ---------------------------------------------------------------- serve
    async def serve(self):
        self.server = await websockets.serve(
            self._handler, self.host, self.port,
            max_size=None, ping_interval=20, ping_timeout=20,
        )
        print(f"[ws] WebSocket hub listening on ws://{self.host}:{self.port}")

    async def _handler(self, ws, path=None):   # path arg kept for websockets<11
        with self.lock:
            self.clients.add(ws)
        print(f"[ws] client connected ({len(self.clients)} total)")
        receiver = asyncio.ensure_future(self._receiver(ws))
        try:
            await self._sender(ws)
        except (websockets.exceptions.ConnectionClosed, ConnectionError):
            pass
        except Exception as exc:
            print(f"[ws] sender error: {exc!r}")
        finally:
            receiver.cancel()
            with self.lock:
                self.clients.discard(ws)
            print(f"[ws] client disconnected ({len(self.clients)} total)")

    async def _receiver(self, ws):
        """Handle client -> server messages (config, ping)."""
        try:
            async for raw in ws:
                if isinstance(raw, bytes):
                    continue
                try:
                    msg = json.loads(raw)
                except (ValueError, TypeError):
                    continue
                if msg.get("type") == "ping":
                    await ws.send(json.dumps({"type": "pong", "t": msg.get("t", 0)}))
                elif msg.get("type") == "config" and self.on_client_message:
                    self.on_client_message(msg)
        except (websockets.exceptions.ConnectionClosed, ConnectionError, asyncio.CancelledError):
            pass

    async def _sender(self, ws):
        # hello
        hello = {
            "type": "hello", "version": VERSION,
            "demo": bool(getattr(self, "demo_mode", False)),
            "width": getattr(self, "width", 640), "height": getattr(self, "height", 480),
            "mediapipe": bool(getattr(self, "mediapipe_ok", True)),
            "backend_fps": 0.0,
        }
        await ws.send(json.dumps(hello))

        last_ver, last_jver = -1, -1
        while True:
            await asyncio.sleep(1 / 26)

            # drain queued events first (gestures must feel instant)
            while not self.event_queue.empty():
                try:
                    ev = self.event_queue.get_nowait()
                    await ws.send(json.dumps(ev))
                except asyncio.QueueEmpty:
                    break

            snap, ver = self.frame_slot.get()
            if ver != last_ver and snap is not None:
                last_ver = ver
                await ws.send(json.dumps(snap, separators=(",", ":")))

            jpeg, jver = self.jpeg_slot.get()
            if jver != last_jver and jpeg is not None:
                last_jver = jver
                await ws.send(b"\x01" + jpeg)

    async def broadcast(self, message):
        """Push a JSON dict (or raw bytes with 0x01 prefix) to all clients."""
        if not self.clients:
            return
        data = json.dumps(message, separators=(",", ":")) if isinstance(message, dict) else message
        dead = []
        for ws in list(self.clients):
            try:
                await ws.send(data)
            except (websockets.exceptions.ConnectionClosed, ConnectionError):
                dead.append(ws)
        for ws in dead:
            with self.lock:
                self.clients.discard(ws)

    async def close(self):
        if self.server is not None:
            self.server.close()
            await self.server.wait_closed()


class Config:
    """Shared CV-pipeline configuration, updated live from client "config" msgs."""

    QUALITY_PRESETS = {
        "low":    {"process_scale": 0.5,  "face_every": 4, "seg_every": 0, "hands_every": 2, "complexity": 0},
        "medium": {"process_scale": 0.62, "face_every": 2, "seg_every": 3, "hands_every": 1, "complexity": 0},
        "high":   {"process_scale": 0.75, "face_every": 1, "seg_every": 2, "hands_every": 1, "complexity": 1},
    }

    def __init__(self):
        self.quality = "medium"
        self.seg_enabled = True
        self.gestures_enabled = True
        self.mirror = True
        self.face_every = 2
        self.seg_every = 3
        self.hands_every = 1
        self.complexity = 0
        self.process_scale = 0.62
        self.jpeg_quality = 72

    def apply_quality(self, name):
        preset = self.QUALITY_PRESETS.get(name)
        if not preset:
            return False
        self.quality = name
        self.process_scale = preset["process_scale"]
        self.face_every = preset["face_every"]
        self.seg_every = preset["seg_every"]
        self.hands_every = preset["hands_every"]
        self.complexity = preset["complexity"]
        return True

    def handle(self, msg):
        """Apply a client config message; returns ("quality_changed"|None, resolution|None)."""
        quality_changed = None
        resolution = None
        q = msg.get("quality")
        if q and q != self.quality and self.apply_quality(q):
            quality_changed = q
        if "seg" in msg:
            self.seg_enabled = bool(msg["seg"])
        if "gestures" in msg:
            self.gestures_enabled = bool(msg["gestures"])
        if "mirror" in msg:
            self.mirror = bool(msg["mirror"])
        if "face_every" in msg:
            self.face_every = max(1, int(msg["face_every"]))
        res = msg.get("resolution")
        if res in ("640x480", "1280x720"):
            resolution = tuple(int(v) for v in res.split("x"))
        return quality_changed, resolution


class StaticServer:
    """Serves frontend/ over HTTP so the browser can load ES modules and shaders."""

    def __init__(self, directory, host="127.0.0.1", port=8000):
        self.directory = directory
        self.host = host
        self.port = port
        self.httpd = None

    def start(self):
        import functools
        from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

        class H(SimpleHTTPRequestHandler):
            __init__ = functools.partialmethod(SimpleHTTPRequestHandler.__init__, directory=self.directory)

            def log_message(self, fmt, *args):   # silence request spam
                pass

            def end_headers(self):
                # the UI is a live-dev surface: never let the browser cache it
                self.send_header("Cache-Control", "no-store, must-revalidate")
                self.send_header("Pragma", "no-cache")
                super().end_headers()

        self.httpd = ThreadingHTTPServer((self.host, self.port), H)
        t = threading.Thread(target=self.httpd.serve_forever, daemon=True, name="http")
        t.start()
        print(f"[http] UI served at http://{self.host}:{self.port}/")

    def stop(self):
        if self.httpd is not None:
            try:
                self.httpd.shutdown()
            except Exception:
                pass
