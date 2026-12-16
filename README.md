# SPIDER-OS - Real-Time Spider-Man Suit-Up AR

A complete, real-time webcam AR experience: stand in front of your webcam,
raise both hands, and watch a Spider-Man-inspired nanotech suit assemble
around your body live - particles rushing in, red and blue armor sections,
glowing web patterns, an expressive mask with white lenses, and cinematic VFX.

Everything is rendered live over the camera feed. No static image overlays,
no fake effects - the suit is redrawn every frame from your tracked skeleton
and face landmarks, and follows your movement continuously.

![final suit](docs/screenshots/04-final-suit.jpg)

---

## 1. Feature overview

- **4-stage cinematic transformation**: Normal human -> Nanotech activation ->
  Progressive suit assembly -> Suit online (about 10 seconds, skippable by RESET).
- **Landmark-aligned suit**: chest, back, arms, gloves, waist/abdomen, legs,
  boots, shoulder and neck sections, drawn procedurally on 2D overlays with
  gradients, webbing and assembly-front glow.
- **Face mask**: red material spreads over your face, black web lines draw in,
  white eye lenses pop in with an elastic animation, blink with your real eyes
  and follow head rotation (Face Mesh aligned).
- **Nanotech particles**: red / blue / white energy sprites (GLSL point
  sprites on the GPU) rushing from a spawn ring into your body landmarks,
  with an ambient mode once the suit is online.
- **Energy FX**: animated energy lines along the skeleton, scanning beam,
  transformation waves, electrical sparks, HUD brackets and a rotating chest
  reticle.
- **Web shooting**: point at the camera - a glowing web strand snaps out from
  your wrist along your finger direction and leaves a web splat. Wrist-anchored,
  so it tracks your hand.
- **Gesture controls** (MediaPipe Hands, stabilized with cooldowns):
  | Gesture | Action |
  |---|---|
  | Open palm held ~1s | Activate suit transformation |
  | Both wrists above shoulders | Trigger the suit-up sequence |
  | Closed fist held | Charge energy (release for a shockwave) |
  | Pointing finger | Shoot a web |
  | Both palms open | Particle burst |
- **Futuristic HUD**: tracking status, render + CV FPS, transformation
  progress with per-part checklist, quality modes, particle intensity slider,
  suit render quality, 720p toggle, fullscreen, sound toggle, gesture toggle.
- **Synthesized sound**: all transformation SFX are generated with Web Audio
  (no audio files), mutable at any time (M key).
- **Demo mode**: a synthetic actor with scripted gestures lets you run the
  whole experience with no webcam and no MediaPipe at all.

## 2. Architecture

```
   webcam --> [ Python backend ]                        [ Browser frontend ]
             camera.py          JPEG frames + JSON     Three.js/WebGL particles
             pose_tracking.py   landmarks over   --->  2D canvas suit overlays
             face_tracking.py   WebSocket (8765)       face mask + lens animation
             hand_tracking.py                          web shooting, waves
             segmentation.py    static UI over         HUD (GSAP animations)
             gesture engine     HTTP (8000)            sound synth
             demo_skeleton.py
```

- The backend owns the camera (single device owner, no permission prompts in
  the browser), runs MediaPipe (Pose + Face Mesh + Hands + Selfie
  Segmentation) on downscaled frames, smooths landmarks, classifies gestures
  with stabilization/cooldowns, and streams:
  - binary messages: `0x01 + JPEG` preview frames
  - JSON messages: pose (33 pts), face (468 pts), hands (21 pts each),
    RLE-compressed segmentation masks, gesture/charge events, status.
- The frontend renders four stacked layers over the preview:
  1. camera preview canvas
  2. cinematic background dim (person-shaped cutout from the seg mask)
  3. suit overlays (body + mask, redrawn every frame)
  4. WebGL particles + scanning beam (GLSL: `effects/shaders/suit.vert`,
     `suit.frag`), with a complete 2D fallback if WebGL is unavailable
  5. fx canvas: webs, waves, charge rings, energy lines, motion trails

Added beyond the original outline (allowed improvements):
`backend/protocol.py` (wire format + RLE), `backend/demo_skeleton.py`
(synthetic actor), `backend/http_server` folded into `websocket_server.py`
(std-lib static server so no extra dependency is needed), frontend
`ui/sfx.js` (Web Audio synth), vendored `frontend/lib/` (Three.js r128 +
GSAP 3.12.5) so the app runs fully offline.

## 3. Installation (Linux)

```bash
# one-time system packages (most desktop distros already have them)
sudo apt install python3 python3-venv python3-pip libgl1 libglib2.0-0

# project
unzip spiderman-suitup.zip   # or git clone
cd spiderman-suitup
chmod +x run.sh
```

## 4. Running

```bash
./run.sh                 # webcam mode - opens http://127.0.0.1:8000 automatically
./run.sh --demo          # no webcam? synthetic actor + scripted gestures
./run.sh --camera 1      # use a different camera index
./run.sh --resolution 1280x720   # optional 720p
```

Manual alternative:

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python backend/main.py            # add --demo for the synthetic actor
```

Then press **SUIT UP** (or raise both hands / hold an open palm).

### Keyboard shortcuts
`S` suit-up, `R` reset, `W` web shot, `M` mute, `F` fullscreen.

## 5. Performance (target: AMD E2-class CPU, integrated graphics, 4 GB RAM)

- Camera preview at 640x480 (720p optional), CV processed at 320-400px wide.
- MediaPipe `model_complexity=0`, hands/face/seg are frame-skipped
  adaptively: if a frame takes more than ~55 ms the backend automatically
  thins out face and segmentation updates instead of dropping body tracking.
- Preview JPEGs are only encoded while a browser is connected.
- Rendering: one GL draw call for all particles, cached sprites for emblem /
  splats / noise, no per-frame shadowBlur, DPR capped per quality mode.
- Quality presets:

| Mode | CV scale | Face rate | Particles | Suit render |
|---|---|---|---|---|
| LOW  | 0.50 | every 4th | 190 | flat shading, no webbing |
| MEDIUM (default) | 0.62 | every 2nd | 430 | webbing + gradients |
| HIGH | 0.75 | every frame | 820 | fabric noise + DPR 1.4 + motion trails |

Realistic expectation on an AMD E2: 15-24 FPS rendering, 12-20 FPS tracking
on LOW/MEDIUM. 60 FPS is not promised on that hardware - the app adapts
instead (auto-suggests LOW when FPS drops, 2D fallback when WebGL fails).

## 6. Error handling

| Problem | Behavior |
|---|---|
| Camera busy / missing / no permission | Friendly checklist in the terminal, error card in the UI, demo-mode suggestion |
| MediaPipe import/init failure | App keeps running, tracking disabled with fix instructions, `--demo` works without MediaPipe |
| WebSocket drop | Splash shows reconnect attempts (12, backoff), then error card with RETRY |
| WebGL unavailable / GL crash | Automatic 2D particle + beam fallback with a toast |
| Body tracking loss | Landmarks held and faded (ghost suit at 38% alpha), status turns LOST, no floating overlays |
| Low FPS | Toast + automatic switch to LOW tracking quality |

## 7. Project structure

```
spiderman-suitup/
├── backend/
│   ├── main.py              orchestration + CV loop + CLI
│   ├── camera.py            V4L2 capture, MJPG, selfie mirror, recovery
│   ├── pose_tracking.py     MediaPipe Pose (33 smoothed landmarks)
│   ├── face_tracking.py     MediaPipe Face Mesh (468 pts)
│   ├── hand_tracking.py     MediaPipe Hands + gesture engine (stabilized)
│   ├── segmentation.py      Selfie Segmentation -> RLE mask
│   ├── demo_skeleton.py     synthetic actor for camera-less runs
│   ├── protocol.py          wire format, RLE, landmark indices
│   └── websocket_server.py  WebSocket hub + std-lib static HTTP server
├── frontend/
│   ├── index.html           layered canvases + HUD
│   ├── style.css            futuristic theme, scanlines, responsive
│   ├── app.js               WS client, state, render loop, layering
│   ├── assets/favicon.svg
│   ├── suit/
│   │   ├── suitup.js        transformation state machine + suit renderer
│   │   ├── body_alignment.js landmark smoothing + rig derivation
│   │   ├── mask.js          Face-Mesh-aligned Spider-Man mask
│   │   └── web_shooting.js  web strands, splats, wrist anchoring
│   ├── effects/
│   │   ├── particles.js     GPU nanotech particles (+2D fallback)
│   │   ├── energy.js        beams, energy lines, waves, charge, trails
│   │   └── shaders/         suit.vert / suit.frag (GLSL)
│   ├── ui/
│   │   ├── controls.js      HUD bindings, quality modes, fullscreen
│   │   └── sfx.js           synthesized transformation sounds
│   └── lib/                 vendored three.min.js + gsap.min.js (offline)
├── assets/favicon.svg
├── docs/screenshots/        real captures of the running app
├── requirements.txt
├── run.sh                   one-command launcher
├── LICENSE (MIT + trademark notice)
└── README.md
```

## 8. Screenshots

Captured from the actual running app (demo mode, synthetic actor):

| Stage | File |
|---|---|
| Stage 1 - live tracking | `docs/screenshots/01-tracking.jpg` |
| Stage 2 - nanotech scan | `docs/screenshots/02-nanotech.jpg` |
| Stage 3 - assembly | `docs/screenshots/03-assembly.jpg` |
| Stage 4 - final suit | `docs/screenshots/04-final-suit.jpg` |
| Web shooting | `docs/screenshots/05-web-shot.jpg` |

## 9. Troubleshooting

- **"No usable camera"** - close other camera apps; check `ls -l /dev/video*`;
  add yourself to the `video` group (`sudo usermod -aG video $USER`, re-login);
  try `--camera 1`.
- **ImportError: libGL.so.1** - `sudo apt install libgl1 libglib2.0-0`.
- **MediaPipe install fails on Python 3.13+** - MediaPipe wheels currently
  cover Python 3.9-3.12; use a 3.12 or older interpreter
  (`python3.12 -m venv .venv`).
- **First launch hangs downloading models** - MediaPipe fetches its models
  once; check the network, then rerun.
- **Browser opens but shows "BACKEND UNREACHABLE"** - the backend process is
  not running or the port is taken: `python backend/main.py --ws-port 8766`.
- **Suit lags behind movement** - lower suit quality, or try MEDIUM/LOW
  tracking quality; keep decent lighting for stable landmarks.

## 10. Development phases (all implemented)

1. Webcam + body tracking - `camera.py`, `pose_tracking.py`
2. Face tracking + segmentation - `face_tracking.py`, `segmentation.py`
3. Landmark-aligned mask - `suit/mask.js`
4. Red/blue body overlays - `suit/suitup.js`
5. Assembly particle animation - `effects/particles.js` + timeline in `suitup.js`
6. Procedural web textures + emblem - `suitup.js` (chest web, emblem sprite), `mask.js`
7. Gestures + web shooting - `hand_tracking.py`, `suit/web_shooting.js`
8. Cinematic VFX + HUD - `effects/energy.js`, `ui/*`, `index.html`, `style.css`
9. Performance + error handling - quality presets, adaptive frame skipping,
   2D fallbacks, reconnect logic, friendly errors

---

Unofficial fan project for educational purposes. "Spider-Man" is a trademark
of Marvel Characters, Inc.; this project is not affiliated with Marvel or
Disney. All visuals are procedural - no copyrighted assets are included.
