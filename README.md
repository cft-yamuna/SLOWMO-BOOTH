# 🎬 SlowMo Booth

An award-show style **instant slow-motion photo booth**. A DSLR feeds video over
HDMI into a capture card; **FFmpeg** (not the browser) records it; a Node.js
backend processes the 1.5-second capture into a full-frame landscape slow-motion
clip; and a polished React frontend drives
the whole guest experience.

```
DSLR (Canon EOS M50 Mark II)
   → HDMI
   → Capture Card
   → FFmpeg            ← records directly from the capture device
   → Node.js Backend   ← controls recording + processing, WebSocket status
   → React Frontend    ← only controls the process, never records video
```

> The browser **never** uses `MediaRecorder` to record the real video. It only
> shows a live preview and tells the backend when to start and finish. FFmpeg does the
> actual capture from the configured device.

---

## ✨ Features

- Elegant, event-ready fullscreen UI (Welcome → Camera → Name → Processing → Output).
- FFmpeg recording from a **configurable** capture device (webcam in dev, HDMI
  capture card in prod) — change one env var, nothing else.
- One-tap, **1.5-second capture**. The whole clip plays at quarter speed by default
  (about six seconds of output).
- Exports the full landscape capture frame as an H.264 MP4 (**1280×720** with the bundled camera settings).
- Real-time processing status via **WebSocket**.
- Output screen with autoplay/looping preview, **Download**, **Create Another**,
  and an optional **download QR code**.
- Friendly error handling for missing devices, FFmpeg failures, empty clips, etc.

---

## 📁 Folder structure

```
Slowmo-booth/
├── package.json                # root scripts (run both apps together)
├── README.md
├── backend/
│   ├── .env.example            # capture-device + slow-mo configuration
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts            # Express + WebSocket server
│       ├── config.ts           # all env-driven configuration
│       ├── bus.ts              # status event bus → WebSocket
│       ├── ffmpeg.ts           # record + slow-motion processing (the core)
│       └── routes.ts           # REST API
└── frontend/
    ├── .env.example
    ├── index.html
    ├── package.json
    ├── vite.config.ts
    ├── tailwind.config.js
    └── src/
        ├── main.tsx
        ├── App.tsx             # linear step state machine
        ├── api.ts              # backend client + URLs
        ├── types.ts
        ├── hooks/useCameraPreview.ts
        └── pages/
            ├── Welcome.tsx
            ├── NameEntry.tsx
            ├── Camera.tsx
            ├── Processing.tsx
            └── Output.tsx
```

---

## ✅ Prerequisites

1. **Node.js 18+** and npm.
2. **FFmpeg + ffprobe** installed and on your PATH (or set `FFMPEG_PATH` /
   `FFPROBE_PATH` in `backend/.env`).

   - **Windows:** `winget install Gyan.FFmpeg` (or download from
     <https://www.gyan.dev/ffmpeg/builds/> and add the `bin` folder to PATH).
   - **macOS:** `brew install ffmpeg`
   - **Linux:** `sudo apt install ffmpeg`

   Verify: `ffmpeg -version` and `ffprobe -version`.

---

## 🚀 Installation

From the project root:

```bash
# install root tooling (concurrently) + both apps
npm install
npm run install:all

# create your env files
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

> On Windows PowerShell use `Copy-Item backend/.env.example backend/.env`.

---

## 🧪 Development (laptop webcam)

1. **Find your webcam's device name** (so FFmpeg can open it):

   - **Windows:** `ffmpeg -list_devices true -f dshow -i dummy`
     (or start the backend and open <http://localhost:4000/api/devices>)
   - **macOS:** `ffmpeg -f avfoundation -list_devices true -i ""`
   - **Linux:** `v4l2-ctl --list-devices`

2. **Edit `backend/.env`**, e.g. on Windows:

   ```env
   CAPTURE_INPUT_FORMAT=dshow
   CAPTURE_DEVICE=Integrated Camera
   ```

   macOS example: `CAPTURE_INPUT_FORMAT=avfoundation` and `CAPTURE_DEVICE=0`.
   Linux example: `CAPTURE_INPUT_FORMAT=v4l2` and `CAPTURE_DEVICE=/dev/video0`.

3. **Run both apps:**

   ```bash
   npm run dev
   ```

   - Frontend: <http://localhost:5173>
   - Backend:  <http://localhost:4000/api/health>

4. Walk through: **Start → Capture → automatic stop after 2s → enter name →
   Download**.

> **Note on the preview:** the browser preview is released the moment you press
> **Capture**, because the capture device is exclusive — FFmpeg needs sole
> access to record. During recording you'll see a "Recording…" screen with a
> live timer. This is expected and matches how real capture-card booths behave.

---

## 🎥 Production (DSLR + HDMI capture card)

1. Connect: **DSLR → HDMI out → capture card → USB → PC**. Put the camera in
   "clean HDMI output" / movie mode (no on-screen info overlay).
2. Find the capture card's device name (same commands as above). USB capture
   cards usually appear as a UVC device named e.g. `USB Video`, `HD Capture`,
   `MiraBox Capture`, etc.
3. **Edit `backend/.env`:**

   ```env
   CAPTURE_INPUT_FORMAT=dshow
   CAPTURE_DEVICE=USB Video
   # use the highest genuine frame rate the camera and card support:
   CAPTURE_VIDEO_SIZE=1280x720
   CAPTURE_FRAMERATE=60
   CAPTURE_INPUT_VCODEC=mjpeg
   ```

   Check the card's advertised modes with
   `ffmpeg -list_options true -f dshow -i video="USB Video"`. The true frame
   rate cannot exceed the camera's HDMI signal, even if the card advertises 60 fps.

4. **Build once, then run the stable production server:**

   ```bash
   npm run build      # builds backend (dist) + frontend (static)
   npm start          # serves API+WS on :4000 and the built UI on :5173
   ```

   Use `npm start` for the actual event — it runs the built backend (`node
   dist`) which, unlike `npm run dev`, does **not** auto-restart, so editing a
   file can never drop an in-progress recording. Use `npm run dev` only while
   actively changing code. Don't run both at once (they share ports 4000/5173).

5. For a kiosk, open <http://localhost:5173> fullscreen (F11) on the booth screen.

### Running the booth from a phone/tablet on the same Wi-Fi

`frontend/.env` `VITE_BACKEND_URL` is blank by default, so the UI auto-targets
`http://<the-host-running-it>:4000`. Open
`http://<PC-LAN-IP>:5173` on the device. The **download QR code** also points at
the LAN URL so guests can grab their video on their phone.

---

## ⚙️ Configuration reference (`backend/.env`)

| Variable               | Purpose                                              | Example            |
| ---------------------- | ---------------------------------------------------- | ------------------ |
| `PORT`                 | Backend HTTP/WebSocket port                          | `4000`             |
| `FFMPEG_PATH`          | Path to ffmpeg (if not on PATH)                      | `ffmpeg`           |
| `FFPROBE_PATH`         | Path to ffprobe (if not on PATH)                     | `ffprobe`          |
| `CAPTURE_INPUT_FORMAT` | `dshow` / `avfoundation` / `v4l2`                    | `dshow`            |
| `CAPTURE_DEVICE`       | Device **name** (Win/mac) or **path** (Linux)        | `USB Video`        |
| `CAPTURE_AUDIO_DEVICE` | Optional audio device (blank = video only)           | *(blank)*          |
| `CAPTURE_VIDEO_SIZE`   | Optional capture resolution                          | `1280x720`         |
| `CAPTURE_FRAMERATE`    | Requested capture framerate                          | `60`               |
| `NORMAL_HEAD`         | Normal-speed seconds before slow motion             | `0`                |
| `SLOW_DURATION`        | Seconds of source footage to slow                    | `1.5`                |
| `SLOW_FACTOR`          | Slow-motion factor (4 = quarter speed)                  | `4`                |
| `SLOWMO_STYLE`         | `rife` (AI, smoothest) / `blend` / `optical` / `stretch` | `rife`         |
| `OUTPUT_FPS`           | Final video framerate                                | `30`               |
| `OUTPUT_PORTRAIT`      | Enable a 1080×1920 portrait crop                     | `false`            |
| `CAPTURE_ROTATE`       | Rotate a portrait-mounted camera: `cw`/`ccw`/`none`  | `none`             |
| `RIFE_BIN` / `RIFE_MODEL` | Override the bundled RIFE binary / model path     | *(bundled)*        |
| `RIFE_GPU_ID`          | RIFE device: blank=auto, `-1`=CPU, `0`/`1`=GPU       | *(blank)*          |
| `TMP_DIR`              | Where raw + final videos are stored                  | `tmp`              |
| `VERBOSE_FFMPEG`       | `true` to log full FFmpeg commands                   | `false`            |

---

## 🔌 API

| Method | Endpoint                      | Description                                  |
| ------ | ----------------------------- | -------------------------------------------- |
| POST   | `/api/record/start`           | Start FFmpeg recording (`{ name }`)          |
| POST   | `/api/record/stop`            | Stop recording, begin processing (async)     |
| GET    | `/api/video/latest`           | Metadata for the latest processed video      |
| GET    | `/api/video/file/:filename`   | Stream the video for playback (HTTP range)   |
| GET    | `/api/download/:filename`     | Download the final MP4                        |
| GET    | `/api/devices`                | (Windows) list dshow capture devices         |
| GET    | `/api/health`                 | Health + current capture config              |
| WS     | `/ws`                         | Live processing status updates               |

WebSocket messages: `{ type: 'status'|'done'|'error', message, progress?, filename? }`.

---

## 🎞️ How the slow-motion works (FFmpeg)

### 1. Recording (capture → temp file)

The exact input flags depend on the OS/format. On Windows (dshow):

```bash
ffmpeg -y -f dshow -vcodec mjpeg -framerate 60 -video_size 1280x720 \
  -rtbufsize 256M -i video="USB Video" -c:v libx264 -preset ultrafast \
  -pix_fmt yuv420p -an -t 3 tmp/raw/raw_<name>.mp4
```

`ultrafast` helps the encoder keep up with the live feed. With color-bar
trimming enabled, FFmpeg captures up to three seconds to allow HDMI lock time.
The backend takes the first 1.5 seconds of usable footage for the final clip.

### 2. Processing (landscape + whole-clip slow motion)

The backend keeps the full capture frame by default and applies any configured rotation.
It then slows the entire usable 1.5-second recording by `SLOW_FACTOR=4`. A full
1.5-second capture therefore becomes about six seconds of video. Audio is
omitted to avoid pitch and sync artifacts. If the capture card emits initial
color bars while its HDMI signal locks, those frames are removed first.

### 3. Buttery slow-motion via AI interpolation (RIFE) — the default

`SLOWMO_STYLE=rife` interpolates the slow-motion clip with
**[rife-ncnn-vulkan](https://github.com/nihui/rife-ncnn-vulkan)** on the GPU
instead of `setpts`/`minterpolate`. It synthesises **exactly** the number
of frames the slowed section needs (`slowLen × SLOW_FACTOR × OUTPUT_FPS`), which
makes it **source-fps-agnostic**: 30, 50 or 60fps capture all produce smooth
output with no config change. If the RIFE binary/model is missing it falls back
to `blend` automatically.

The `rife-v4.6` model + binary (~17MB) are bundled under
`backend/vendor/`. The other ~430MB of unused RIFE models are **not** committed;
to get them, re-download the release zip from the link above and unzip it there.
Other styles remain available: `blend` (soft motion blur, CPU, fast), `optical`
(FFmpeg `minterpolate` optical flow), `stretch` (plain frame-stretch).

---

## 🛠️ Troubleshooting

| Symptom                                   | Fix                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------- |
| "Capture device … was not found"          | Run the list command; copy the exact device name into `.env`.       |
| "Capture device … is busy"                | Close other apps using the camera (Zoom, browser tabs, OBS).        |
| "FFmpeg not found"                        | Install FFmpeg or set `FFMPEG_PATH`/`FFPROBE_PATH`.                  |
| Recording is too short / empty            | Check that the HDMI signal is live before pressing Capture.          |
| Video won't play on the Output screen     | Check the backend console for FFmpeg errors; set `VERBOSE_FFMPEG=true`. |
| QR code on phone can't download           | Phone must be on the same Wi-Fi; use the PC's LAN IP, not localhost. |
| dshow device name with special characters | Keep the name exactly as listed, including spaces.                   |

---

## 📦 Notes

- Raw captures are deleted automatically after processing. Final videos remain in
  `backend/tmp/videos/`.
- For a permanent install, run the backend with a process manager (e.g. `pm2`)
  and serve the built frontend behind it.
