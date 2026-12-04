# Motion Studio

Motion Studio is a local browser-based editor. It applies motion presets with FFmpeg and renders portrait MP4s with the included Brandcast frame.

## Run locally

1. Install Python 3.10 or newer and make sure `ffmpeg` and `ffprobe` are on your PATH.
2. Install the Python dependencies with `python -m pip install -r requirements.txt`.
3. Run `python -B server.py` from this folder. On Windows, you can also run `Start Website.cmd`.

| Route | What it does |
| --- | --- |
| [Guest registration](http://127.0.0.1:8767/tab) | Collects the guest's name and email. |
| [Studio](http://127.0.0.1:8767/studio) | Uploads a video and applies a motion preset. |
| [Output](http://127.0.0.1:8767/output) | Plays the finished clip and offers the MP4 download. |

Guest records and completed exports are stored in the local `data/` directory. The application listens on loopback by default.
