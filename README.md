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
   → Node.js Backend   ← owns the take end-to-end, broadcasts state
   → React Frontend    ← three synchronized screens, never records video
```

The booth runs across **three screens at once**, all served by the same build:

| Screen | Where | URL | What it does |
| --- | --- | --- | --- |
| **Entry** | Tablet at the queue | `/?role=entry` | Name, email, motion style, **Start** |
| **Camera** | Laptop at the camera | `/?role=camera` | Live preview, 3-2-1, pose cues — *display only* |
| **Output** | Tablet at the exit | `/?role=output` | Latest video + QR, past takes scrolling by |

Open the plain URL on a device once and it will ask which screen it is; the
choice is remembered. See *The three screens* below.

> The browser **never** uses `MediaRecorder` to record the real video. It only
> shows a live preview and tells the backend when to start/stop. FFmpeg does the
> actual capture from the configured device.

---

## ✨ Features

- **Three synchronized screens** — entry tablet, camera laptop and output
  tablet, each a view of one server-owned session. Any screen can be reloaded
  mid-take without disturbing the others.
- Guest details (**name + email**) collected up front on the entry tablet, saved
  with every clip and optionally inserted into a Supabase `guests` table.
- Output screen with a **QR code** for the finished clip plus an
  **auto-scrolling gallery** of the evening's earlier takes (tap one to replay it).
- **Four motion styles**, each matched to a robot sequence: **Slow-Mo Spin**,
  **Bullet Time**, **Freeze Frame** and **Speed Ramp**. Each has a 3-2-1 countdown,
  on-screen cues for the guest, and its own speed curve (smooth ramps, AI slow-mo,
  freeze-hold with a light burst). See *Motion styles* below.
- FFmpeg recording from a **configurable** capture device (webcam in dev, HDMI
  capture card in prod) — change one env var, nothing else.
- **Partial** slow motion: only the middle ~2s is slowed to 2×; the rest stays
  normal speed, merged seamlessly. (Configurable.)
- Always outputs **portrait 1080×1920** H.264 MP4, intelligently centre-cropped.
- **No waiting screens** — clips render in a background queue, so the next guest can
  start as soon as the camera stops.
- Output screen with an autoplaying looping preview and a **QR code** pointing
  at the guest's clip in the cloud.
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
│       ├── bus.ts              # status + session event bus → WebSocket
│       ├── session.ts          # the booth session: one take, three screens
│       ├── gallery.ts          # past-takes index + poster-frame thumbnails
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
        ├── App.tsx             # picks the screen for this device's role
        ├── roles.ts            # ?role= / localStorage role resolution
        ├── api.ts              # backend client + URLs
        ├── types.ts
        ├── hooks/useSession.ts # WebSocket session sync + clock offset
        ├── components/
        │   ├── AutoScroller.tsx   # seamless marquee for the gallery
        │   └── GalleryStrip.tsx   # past-takes rail
        └── screens/
            ├── RolePicker.tsx     # first run: which screen is this?
            ├── EntryScreen.tsx    # 1. name + email + style + Start
            ├── CameraScreen.tsx   # 2. preview, countdown, cues
            └── OutputScreen.tsx   # 3. video + QR + scrolling gallery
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

4. Open the three screens — on one machine, three browser tabs is enough:
   <http://localhost:5173/?role=entry>, `?role=camera` and `?role=output`.

5. Walk through on the **entry** tab: name → email → style → **Start**. Watch the
   countdown and cues on the **camera** tab, then the finished clip and its QR on
   the **output** tab.

> **Note on the preview:** the camera screen's preview is released the moment a
> take starts, because the capture device is exclusive — FFmpeg needs sole access
> to record. During recording that screen shows the countdown and pose cues
> instead of a live image. This is expected and matches how real capture-card
> booths behave.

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

5. On the booth laptop open <http://localhost:5173/?role=camera> fullscreen (F11),
   and point the two tablets at the entry and output URLs below.

### Running the booth from a phone/tablet on the same Wi-Fi

`frontend/.env` `VITE_BACKEND_URL` is blank by default, so the UI auto-targets
`http://<the-host-running-it>:4000`. Open `http://<PC-LAN-IP>:5173` on the device
and pick its screen (or go straight to `?role=…`).

---

## 🖥️ The three screens

One backend, one build, three devices. The backend owns the take from the Start
tap to the finished file and broadcasts a **session snapshot** over the WebSocket
after every transition; each screen simply renders that snapshot. So the devices
can't drift apart, and any of them can be reloaded (or wake from sleep)
mid-take and catch up instantly.

```
  ENTRY tablet            CAMERA laptop              OUTPUT tablet
  name + email            live preview               finished video + QR
  motion style            3-2-1 + pose cues          scrolling past takes
  [ Start ]  ──POST──▶    ▲                          ▲
                          └──── session snapshots ───┘  (WebSocket /ws)
```

| | |
| --- | --- |
| `http://<PC-LAN-IP>:5173/?role=entry` | Tablet at the queue |
| `http://<PC-LAN-IP>:5173/?role=camera` | Laptop at the camera |
| `http://<PC-LAN-IP>:5173/?role=output` | Tablet at the exit |

Open the URL without `?role=` and the device shows a one-time picker; the choice
is saved in that browser's `localStorage`, so a tablet relaunched from its home
screen comes back as the same screen. To re-point a device, open it with a
different `?role=`.

**What happens on a take**

1. The guest fills in name + email, picks a style and taps **Start** on the entry
   tablet. That is the only input the booth takes.
2. The backend goes `arming` (the camera screen drops its preview so FFmpeg can
   take the exclusive capture device), then `recording`.
3. The countdown, the pose cues and the auto-stop all run off the backend's
   recording clock — snapshots carry `startedAt` and `serverNow`, and each screen
   corrects for its own clock drift, so three devices stay frame-accurate.
4. At the end of the countdown the backend fires the style's robot sequence over
   OSC; at the style's length it stops capture by itself.
5. The moment capture stops, the entry tablet is back on a blank registration form
   and the camera screen is back on its preview. Nothing waits for the render: it
   runs in a background queue, one clip at a time, at lower CPU priority than capture.
6. When the clip is done it replaces the previous one on the output tablet, its QR
   fades in once the upload lands, and the guest is logged. It stays there until a
   newer clip replaces it (a gallery clip someone taps plays for a minute, then the
   latest returns).

The entry tablet is locked only while the camera is rolling (two guests can't fight
over one camera). If a background render fails, a note appears on the entry tablet
and the raw capture is kept in `tmp/raw`. Restarting the backend drops renders still
in the queue, so let `pendingRenders` in `/api/health` reach 0 first.
`POST /api/session/reset` is the escape hatch for a stuck take: it stops capture and
discards that clip, leaving queued renders alone.

The camera screen is **display only** by design: with Start on another device, a
browser timer on a third screen can't be responsible for stopping the camera — a
tablet going to sleep would leave FFmpeg recording forever.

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
| `ERROR_DWELL_SECONDS`  | How long a capture error stays on screen before the booth frees itself | `10` |
| `ARM_DELAY_MS`         | Pause between Start and opening the capture device, so the camera screen can release the preview. Raise it if recording sometimes fails with "device busy" | `400` |
| `GALLERY_LIMIT`        | Most recent takes kept in the output gallery         | `200`              |
| `SUPABASE_GUESTS_TABLE`| Table that guest details are inserted into           | `guests`           |

---

## 📇 Guest details (name + email)

The entry tablet requires a name and a valid-looking email. Both are stored with
the clip in `tmp/gallery.json`, and **the email is never sent to any screen** —
`GET /api/videos` strips it, so the output tablet can't leak another guest's
address.

If Supabase is configured, each finished take also inserts one row into the
`SUPABASE_GUESTS_TABLE` table (default `guests`). Create it once in the Supabase
SQL editor:

```sql
create table public.guests (
  id         bigint generated always as identity primary key,
  name       text,
  email      text,
  style      text,
  filename   text,
  share_url  text,
  created_at timestamptz default now()
);

-- Only needed if you're using the anon key rather than service_role:
alter table public.guests enable row level security;
create policy "booth can insert" on public.guests
  for insert to anon with check (true);
```

The insert happens **after** the cloud upload settles, so `share_url` holds the
public link to that guest's clip. It is best-effort: a missing table, a blocked
policy or no internet is logged and never holds up a guest's video. Nothing in
the booth sends email — export the table from the Supabase dashboard when you
want to mail the clips out.

---

## 🔌 API

| Method | Endpoint                      | Description                                  |
| ------ | ----------------------------- | -------------------------------------------- |
| GET    | `/api/styles`                 | Motion styles (name, countdown, cues, length) |
| GET    | `/api/session`                | Current booth snapshot (what all 3 screens render) |
| POST   | `/api/session/start`          | Run a take (`{ name, email, style }`)        |
| POST   | `/api/session/reset`          | Back to idle; cancels a stuck take           |
| GET    | `/api/videos`                 | Past takes for the output gallery (`?limit=&exclude=`) |
| GET    | `/api/thumb/:filename`        | Poster frame for a gallery item (generated on demand) |
| POST   | `/api/record/start`           | *(legacy)* start a take without an email     |
| POST   | `/api/record/stop`            | *(legacy)* stop the current take early       |
| GET    | `/api/video/latest`           | Metadata for the latest processed video      |
| GET    | `/api/video/file/:filename`   | Stream the video for playback (HTTP range)   |
| GET    | `/api/download/:filename`     | Download the final MP4                        |
| GET    | `/api/devices`                | (Windows) list dshow capture devices         |
| GET    | `/api/health`                 | Health + current capture config              |
| WS     | `/ws`                         | Live processing status updates               |

WebSocket messages:

- `{ type: 'session', session: { ... } }` — the snapshot the three screens render.
  Sent on connect and after every transition. `phase` is one of `idle`, `arming`,
  `recording`, `error`; `latest` is the clip on the output screen.
- `{ type: 'status'|'done'|'error', message, progress?, filename? }` — raw pipeline
  progress, kept for debugging.

`POST /api/session/start` answers **409** while another guest is being
recorded, and **400** on a missing name or malformed email.

---

## 🎬 Motion styles

The guest picks a style on the entry tablet, taps **Start**, and the booth runs a 3-2-1 countdown
*while already recording*. That way the capture card's "no signal" warm-up frames
fall inside the countdown and get cut. At zero the backend fires that style's robot
sequence over OSC, and the screen shows cues ("Spin!", "Hold your pose"). The take
stops automatically at the style's length. All times below are on the recording
clock (0 = Start tapped, action starts at 3s):

| Style            | Speed curve (playback speed)                                       | Ends with            | Output |
| ---------------- | ------------------------------------------------------------------ | -------------------- | ------ |
| **Slow-Mo Spin** | 3–4s 1× → ease to 0.4× → 4.3–6.7s 0.4× → ease back → 7–8s 1×       | guest's final pose   | ~8.9s  |
| **Bullet Time**  | 3–3.6s 1× → ramp → 4–6.5s 0.3× (frozen orbit)                      | 1.5s hero-frame hold + flash (+ logo) | ~11s |
| **Freeze Frame** | 3–4s push 1×→2× → 4–4.4s ease 2×→1× → 4.4–5.5s 1×                  | 2s freeze + light burst | ~4s |
| **Speed Ramp**   | 3–4s 1×→2.5× → 4–5s ramp to 0.25× → 5–7s 0.25× → ease → 7.3–8s 1× | hero close-up        | ~11s   |

How it renders (`backend/src/timeline.ts`): the speed curve is turned into an
exact list of output frames. Frames at real time or faster come straight from the
capture. Everything slower than real time comes from a single RIFE pass over the
slow span, interpolated densely enough for its slowest speed, so ramps are smooth
rather than stepped. Holds re-use the final frame with a flash, a punchier grade
and a vignette. Renders take about 3–15s on an RTX 3050.

Tune the timelines in `backend/src/styles.ts`. Line the effect up with the robot
using `TIMELINE_OFFSET`, and give each style its own robot sequence with
`OSC_ADDRESS_<STYLE>` (see `.env.example`). Requests to `/api/record/start` without
a `style` still use the classic `NORMAL_HEAD`/`SLOW_DURATION`/`SLOW_FACTOR` slow-mo.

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

- Raw captures are deleted automatically after a successful render. Final videos remain in
  `backend/tmp/videos/`.
- For a permanent install, run the backend with a process manager (e.g. `pm2`)
  and serve the built frontend behind it.
