"""Probe, preview, and render the Motion Studio presets with FFmpeg."""

from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


FPS = 60
BRAND_FRAME = Path(__file__).resolve().with_name("Frame 1.png")
FRAME_WIDTH, FRAME_HEIGHT = 1080, 1920
WINDOW_X, WINDOW_Y, WINDOW_WIDTH, WINDOW_HEIGHT = 32, 126, 1015, 1668
STYLES = {
    "double-slow-mo": ("Double Slow-Mo", "Normal → slow → normal → slow → normal finish"),
    "speed-ramp": ("Speed Ramp", "Normal opening, fast push, smooth slowdown"),
    "freeze-frame": ("Freeze Frame", "Slow motion, then ease into a held frame"),
    "complete-slow-mo": ("Complete Slow-Mo", "Steady slow motion across the entire clip"),
}
HIDDEN_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class ExportCancelled(Exception):
    pass


@dataclass(frozen=True)
class Video:
    path: Path
    duration: float
    width: int
    height: int
    frame_rate: float


@dataclass(frozen=True)
class Plan:
    timestamp_expression: str
    frames: int

    @property
    def duration(self):
        return self.frames / FPS


def executable(name):
    bundled = Path(__file__).resolve().parent / (name + ".exe")
    path = str(bundled) if bundled.is_file() else shutil.which(name)
    if not path:
        raise RuntimeError(f"{name} is required. Install FFmpeg and add its bin folder to PATH.")
    return path


def capture(command):
    completed = subprocess.run(command, capture_output=True, creationflags=HIDDEN_WINDOW, timeout=30)
    if completed.returncode:
        detail = completed.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(detail or "The video could not be read.")
    return completed.stdout


def positive_number(*values):
    for value in values:
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(number) and number > 0:
            return number
    raise ValueError("Could not determine the duration of this video.")


def probe_video(path):
    path = Path(path).resolve(strict=True)
    data = json.loads(capture([
        executable("ffprobe"), "-v", "error", "-select_streams", "V:0",
        "-show_entries", "stream=duration,width,height,avg_frame_rate:stream_side_data=rotation:format=duration",
        "-of", "json", str(path),
    ]))
    streams = data.get("streams", [])
    if not streams:
        raise ValueError("Choose a file with a playable video track.")
    stream = streams[0]
    duration = positive_number(stream.get("duration"), data.get("format", {}).get("duration"))
    numerator, denominator = stream.get("avg_frame_rate", "0/0").split("/")
    frame_rate = float(numerator) / float(denominator) if float(denominator) else 0.0
    width, height = int(stream["width"]), int(stream["height"])
    rotation = next((item["rotation"] for item in stream.get("side_data_list", []) if "rotation" in item), 0)
    if abs(rotation) % 180 == 90:
        width, height = height, width
    return Video(path, duration, width, height, frame_rate)


def thumbnail(video):
    return capture([
        executable("ffmpeg"), "-v", "error", "-nostdin", "-ss", f"{video.duration * .16:.6f}",
        "-i", str(video.path), "-map", "0:V:0", "-frames:v", "1",
        "-vf", "scale=516:298:force_original_aspect_ratio=decrease,setsar=1",
        "-threads", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1",
    ])


def make_plan(duration, style, base_rate):
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Choose a video with a positive duration.")
    if not math.isfinite(base_rate) or not 1 <= base_rate <= 30:
        raise ValueError("Enter an original slow-motion factor from 1× to 30×.")

    hold = 0
    if style == "double-slow-mo":
        sections = [(duration * .30, 1, 1), (duration * .40, .4, .4),
                    (duration * .67, 1, 1), (duration * .82, .3, .3), (duration, 1, 1)]
    elif style == "speed-ramp":
        sections = [(duration * .29, 1, 1), (duration * .37, 1, 1.75),
                    (duration * .40, 1.75, 1.75), (duration * .62, 1.75, .34),
                    (duration, .34, .34)]
    elif style == "freeze-frame":
        slow_rate = .45
        # Keep the slowdown near the end, even when the input is already slowed.
        settle = min(duration * .19, .9 * slow_rate * base_rate / 3)
        slow = min(duration * .24, 1.65 * slow_rate * base_rate)
        ramp = min(duration * .20, .65 * base_rate)
        settle_start = duration - settle
        slow_start = settle_start - slow
        sections = [(slow_start - ramp, 1, 1), (slow_start, 1, slow_rate),
                    (settle_start, slow_rate, slow_rate), (duration, slow_rate, 0)]
        hold = round(1.85 * FPS)
    elif style == "complete-slow-mo":
        sections = [(duration, .42, .42)]
    else:
        raise ValueError("Choose a motion style.")

    timing = []
    start, elapsed = 0.0, 0.0
    for end, rate_in, rate_out in sections:
        span = end - start
        rate_in *= base_rate
        rate_out *= base_rate
        t = f"(T-{start:.12g})"
        p = f"clip({t}/{span:.12g},0,1)"
        if rate_out == 0:
            # Time is the inverse of a cubic approach to the final source frame.
            step = 3 * span / rate_in
            mapped = f"{step:.12g}*(1-pow(1-{p},1/3))"
        elif rate_in == rate_out:
            step = span / rate_in
            mapped = f"{t}/{rate_in:.12g}"
        else:
            slower, faster = 1 / rate_in, 1 / rate_out
            step = span * (slower + faster) / 2
            # Integrate a smoothstep between the two seconds-per-source-second rates.
            mapped = f"{slower:.12g}*{t}+{(faster-slower)*span:.12g}*({p}^3-{p}^4/2)"
        timing.append((end, f"({elapsed:.12g}+({mapped}))"))
        start, elapsed = end, elapsed + step

    expression = timing[-1][1]
    for end, mapped in reversed(timing[:-1]):
        expression = f"if(lt(T,{end:.12g}),{mapped},{expression})"
    return Plan(expression, max(1, round(elapsed * FPS)) + hold)


def publish(rendered, folder, stem):
    index = 1
    while True:
        extra = "" if index == 1 else f"-{index}"
        target = folder / f"{stem}{extra}.mp4"
        try:
            with target.open("xb"):
                pass
        except FileExistsError:
            index += 1
            continue
        try:
            os.replace(rendered, target)
        except OSError:
            target.unlink(missing_ok=True)
            raise
        return target


def frame_filter(width, height):
    """Place the retimed [motion] stream behind the supplied frame artwork."""
    inner_width, inner_height = WINDOW_WIDTH, WINDOW_HEIGHT
    window_ratio = inner_width / inner_height
    source_ratio = width / height
    retained = min(source_ratio / window_ratio, window_ratio / source_ratio)
    if retained >= .85:
        fit = (
            f"[motion]format=yuv444p,scale={inner_width}:{inner_height}:"
            "force_original_aspect_ratio=increase:flags=lanczos,setsar=1,"
            f"crop={inner_width}:{inner_height}:exact=1[window]"
        )
    else:
        fit = (
            "[motion]format=yuv444p,split[foreground][background];"
            f"[foreground]scale={inner_width}:{inner_height}:"
            "force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fit];"
            "[background]scale=152:250:force_original_aspect_ratio=increase,"
            f"crop=152:250,boxblur=15:1,scale={inner_width}:{inner_height},"
            "setsar=1,eq=brightness=-0.18:saturation=0.66[soft];"
            "[soft][fit]overlay=(W-w)/2:(H-h)/2:format=yuv444:shortest=1[window]"
        )

    right = WINDOW_X + inner_width - 1
    bottom = WINDOW_Y + inner_height - 1
    return (
        f"{fit};"
        f"[window]pad={FRAME_WIDTH}:{FRAME_HEIGHT}:{WINDOW_X}:{WINDOW_Y}:black[canvas];"
        "[1:v:0]scale=iw:ih:out_color_matrix=bt709:out_range=tv,format=yuva444p,"
        "geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':"
        f"a='if(between(X,{WINDOW_X},{right})*between(Y,{WINDOW_Y},{bottom}),0,255)'[art];"
        "[canvas][art]overlay=0:0:format=yuv444:eof_action=repeat,"
        "format=yuv420p,setsar=1[framed]"
    )


def export_video(video, style, base_rate, folder, cancel, on_progress):
    if cancel.is_set():
        raise ExportCancelled()
    plan = make_plan(video.duration, style, base_rate)
    if not BRAND_FRAME.is_file():
        raise RuntimeError("Frame 1.png is missing from the Motion Studio folder.")
    folder = Path(folder).resolve()
    folder.mkdir(parents=True, exist_ok=True)
    filters = ["scale=max(2\\,trunc(iw*sar/2)*2):max(2\\,trunc(ih/2)*2)",
               "setsar=1", "settb=AVTB", "setpts=PTS-STARTPTS"]
    if base_rate <= 1 and 0 < video.frame_rate < 90:
        # Fill in intermediate frames for regular footage slowed down by a preset.
        filters += ["tpad=stop_mode=clone:stop_duration=0.15",
                    "framerate=fps=120:interp_start=0:interp_end=255:scene=8.2",
                    f"trim=end={video.duration:.12g}"]
    filters += [f"setpts='{plan.timestamp_expression}/TB'", f"fps={FPS}:start_time=0",
                f"tpad=stop_mode=clone:stop={plan.frames}"]
    graph = f"[0:V:0]{','.join(filters)}[motion];{frame_filter(video.width, video.height)}"

    with tempfile.TemporaryDirectory(prefix=".motion-studio-", dir=folder) as staging:
        rendered = Path(staging) / "render.mp4"
        command = [
            executable("ffmpeg"), "-nostdin", "-v", "error", "-stats_period", "0.25",
            "-progress", "pipe:1", "-filter_complex_threads", "2", "-i", str(video.path),
            "-i", str(BRAND_FRAME), "-filter_complex", graph, "-map", "[framed]", "-an",
            "-frames:v", str(plan.frames),
            "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-threads", "4", "-movflags", "+faststart", str(rendered),
        ]
        with tempfile.TemporaryFile() as errors:
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors,
                                       text=True, creationflags=HIDDEN_WINDOW)
            try:
                with process.stdout as progress:
                    for line in progress:
                        if cancel.is_set():
                            raise ExportCancelled()
                        key, _, value = line.strip().partition("=")
                        if key == "out_time_us" and value.lstrip("-").isdigit():
                            on_progress(max(0, min(.99, int(value) / 1e6 / plan.duration)))
                status = process.wait()
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
            if cancel.is_set():
                raise ExportCancelled()
            if status or not rendered.is_file() or not rendered.stat().st_size:
                errors.seek(0)
                detail = errors.read().decode("utf-8", errors="replace").strip()
                raise RuntimeError(detail or "FFmpeg could not render this video.")
        stem = f"{video.path.stem[:100]}-{style}"
        result = publish(rendered, folder, stem)
        on_progress(1)
        return result
