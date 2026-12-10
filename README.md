# 🎬 SlowMo Booth

An award-show style **instant slow-motion photo booth**. A DSLR feeds video over
HDMI into a capture card; **FFmpeg** (not the browser) records it; a Node.js
backend processes it into a portrait **1080×1920** clip with an iPhone/Google
Photos style **partial slow-motion** effect; and a polished React frontend drives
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
> shows a live preview and tells the backend when to start/stop. FFmpeg does the
> actual capture from the configured device.

---

## ✨ Features

- Fullscreen booth UI (Camera → Name → Processing → Output).
- FFmpeg recording from a **configurable** capture device (webcam in dev, HDMI
  capture card in prod) — change one env var, nothing else.
- **Partial** slow motion: only the middle ~2s is slowed to 2×; the rest stays
  normal speed, merged seamlessly. (Configurable.)
- Always outputs **portrait 1080×1920** H.264 MP4, intelligently centre-cropped.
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

4. Walk through: **Capture → End → enter name → watch it render →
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
   # optional, if the card supports it:
   CAPTURE_VIDEO_SIZE=1920x1080
   CAPTURE_FRAMERATE=30
   ```

   Nothing else in the app changes — only the device configuration.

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

### iPad registration control

Keep the booth display open at `http://<PC-LAN-IP>:5173/` on the laptop. On the
iPad, open `http://<PC-LAN-IP>:5173/tab` and enter the guest's name, email, and
phone number. The laptop opens directly on its capture screen. **Start recording**
on the iPad shows a shared 3, 2, 1 countdown, then starts FFmpeg capture on the
laptop. Capture stops automatically after 8 seconds, then renders
and shows the video. The iPad also shows the finished video and its share QR.
Tap **Home** on either screen to return both devices to the start. Registrations
are also appended on the laptop at `backend/tmp/registrations.jsonl` (or
`<TMP_DIR>/registrations.jsonl`).

To save the registration and processed video URL in one Supabase row, run
[`backend/supabase.sql`](backend/supabase.sql) in the Supabase SQL editor. Set
`SUPABASE_URL` and a server-only **service_role** `SUPABASE_KEY` in
`backend/.env`, and use a public Storage bucket named by `SUPABASE_BUCKET`.
The backend writes to `public.booth_videos` after processing and upload. Each
row contains the guest name, email, phone, registration time, filename, video
URL, and share URL. The QR appears once both the upload and table write succeed.

The iPad and laptop need IP connectivity. Put both on the same router or laptop
hotspot, then use the laptop's LAN IP in the URL (not `localhost`). Allow inbound
TCP ports 5173 and 4000 through the laptop firewall. If the GoPro uses its own
Wi-Fi access point, do not rely on it as the shared booth network: GoPro documents
one Wi-Fi client at a time in AP mode. A separate router/hotspot is the simple
setup, while the camera feed can still reach the laptop through its capture card.
If the laptop must stay connected to the GoPro's Wi-Fi for the camera feed, give
the laptop a second network connection (Ethernet or another Wi-Fi adapter) for
the iPad/router network.

### GoPro Wi-Fi launcher (Windows)

Run `setup.bat` once on each laptop, then open **Pair Device** on the HERO13
Black and run `start-gopro.bat` (or the older `start-gopro (2).bat`). The
launcher installs the Open GoPro SDK in a private Python 3.12 environment on
its first run. Every launch starts by connecting over Bluetooth, reads the
camera's Wi-Fi credentials, connects the laptop to the GoPro Wi-Fi, verifies
the camera API, and starts the booth. Keep the launcher window open while using
the camera. No laptop-specific
network name or GoPro password is stored in the project.

This launcher overrides the capture input for its process: the backend records the
GoPro's MPEG-TS preview stream over UDP port 8554, so no `USB Video` capture
card is required. Normal `start.bat` still uses the capture device configured in
`backend/.env`. The GoPro Wi-Fi preview feed is 720p/30 fps on HERO13 Black;
the slow-motion output is interpolated from that source. A second network
connection is needed for the tablet and Supabase while the laptop Wi-Fi is on
the GoPro access point. Allow Node.js to receive UDP port 8554 if Windows
Firewall prompts for access on the GoPro network.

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
| `CAPTURE_VIDEO_SIZE`   | Optional capture resolution                          | `1920x1080`        |
| `CAPTURE_FRAMERATE`    | Optional capture framerate                           | `30`               |
| `SLOW_DURATION`        | Seconds in the middle to slow down                   | `2`                |
| `SLOW_FACTOR`          | Slow-motion factor (2 = half speed)                  | `2`                |
| `SLOWMO_STYLE`         | `rife` (AI, smoothest) / `blend` / `optical` / `stretch` | `rife`         |
| `OUTPUT_FPS`           | Final video framerate                                | `60`               |
| `CAPTURE_ROTATE`       | Rotate a portrait-mounted camera: `cw`/`ccw`/`none`  | `none`             |
| `RIFE_BIN` / `RIFE_MODEL` | Override the bundled RIFE binary / model path     | *(bundled)*        |
| `RIFE_GPU_ID`          | RIFE device: blank=auto, `-1`=CPU, `0`/`1`=GPU       | *(blank)*          |
| `TMP_DIR`              | Where raw + final videos are stored                  | `tmp`              |
| `VERBOSE_FFMPEG`       | `true` to log full FFmpeg commands                   | `false`            |

---

## 🔌 API

| Method | Endpoint                      | Description                                  |
| ------ | ----------------------------- | -------------------------------------------- |
| POST   | `/api/record/start`           | Start FFmpeg recording (`{ name }`; `/tab` sends name, email, phone) |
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
ffmpeg -y -f dshow -framerate 30 -rtbufsize 256M -i video="USB Video" \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p -an tmp/raw/raw_<name>.mp4
```

`ultrafast` keeps up with the live feed without dropping frames. Recording is
stopped by sending `q` to FFmpeg's stdin, which finalises the MP4 cleanly.

### 2. Processing (portrait + partial slow-mo)

We probe the duration, then build a single `filter_complex` that:

1. Scales + centre-crops the whole clip to portrait **1080×1920**
   (`force_original_aspect_ratio=increase` preserves aspect ratio, then crop).
2. `split`s it into up to three time segments.
3. Re-times **only the middle segment** with `setpts=2.0*(PTS-STARTPTS)` (2×
   slower); the surrounding segments stay at normal speed.
4. `concat`s the segments back into one seamless clip.

For a 6-second clip the middle 2 seconds (≈2s–4s) become 2× slow motion:

```
0–2s  normal  →  2–4s  SLOW (2×)  →  4–6s  normal
```

Example of the generated command (a 3-segment clip):

```bash
ffmpeg -y -i raw.mp4 -filter_complex "\
[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30[v];\
[v]split=3[v0][v1][v2];\
[v0]trim=start=0.000:end=2.000,setpts=PTS-STARTPTS[s0];\
[v1]trim=start=2.000:end=4.000,setpts=2.000*(PTS-STARTPTS)[s1];\
[v2]trim=start=4.000,setpts=PTS-STARTPTS[s2];\
[s0][s1][s2]concat=n=3:v=1:a=0[out]" \
  -map "[out]" -r 30 -c:v libx264 -preset medium -crf 18 \
  -pix_fmt yuv420p -movflags +faststart tmp/videos/<name>.mp4
```

Very short clips are handled gracefully (empty leading/trailing segments are
dropped so `concat` never breaks). Audio is dropped (`a=0` / output is muted),
which is typical for slow-motion booth clips and avoids pitch/sync artifacts.

### 3. Buttery slow-motion via AI interpolation (RIFE) — the default

`SLOWMO_STYLE=rife` (the default) interpolates the slow segment with
**[rife-ncnn-vulkan](https://github.com/nihui/rife-ncnn-vulkan)** on the GPU
instead of `setpts`/`minterpolate`. Only the middle slow window is interpolated
(never the whole clip), so it stays fast. It synthesises **exactly** the number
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
| Recording is too short / empty            | Hold the recording a bit longer (needs ≳0.5s).                       |
| Video won't play on the Output screen     | Check the backend console for FFmpeg errors; set `VERBOSE_FFMPEG=true`. |
| QR code on phone can't download           | Phone must be on the same Wi-Fi; use the PC's LAN IP, not localhost. |
| dshow device name with special characters | Keep the name exactly as listed, including spaces.                   |

---

## 📦 Notes

- Raw captures are deleted automatically after processing. Final videos remain in
  `backend/tmp/videos/`.
- For a permanent install, run the backend with a process manager (e.g. `pm2`)
  and serve the built frontend behind it.

## Capture-first registration and email delivery

This branch keeps the single-screen camera app, GoPro support, soundtrack, and resumable uploads. Open `/` for the camera/display and `/tab` for the tablet. Capture starts recording; registration afterwards saves name, email, phone, city, and age against the take UUID without starting another recording. Processing and cloud upload continue in the background.

The persistent queue and Supabase sender use only `slowmo_deliveries` and the dedicated `slowmo_*` email tables. Registered videos with ready links are emailed automatically by the hosted worker. The private delivery dashboard is a separate project in `dashboard/`; see [dashboard/README.md](dashboard/README.md). A local dashboard preview runs on localhost:4174. Server credentials remain in the ignored root `.env` and are never committed.

Run backend tests with `npm --prefix backend test`, dashboard tests with `npm --prefix dashboard test`, and build both booth apps with `npm run build`. A stalled upload is aborted after two minutes without progress and remains queued for retry. Completed uploads restore their QR links from disk after restarting offline.
