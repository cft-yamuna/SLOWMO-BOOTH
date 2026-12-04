"""Run Motion Studio on the local computer."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Lock
from uuid import uuid4
import argparse
import math
import re
import shutil
import sqlite3
import subprocess
import time

from flask import Flask, abort, jsonify, redirect, request, send_file
from werkzeug.utils import secure_filename

from video_engine import ExportCancelled, STYLES, Video, export_video, make_plan, probe_video, thumbnail


@dataclass
class Source:
    video: Video
    name: str
    poster: Path | None


@dataclass
class Job:
    style: str
    submitted: int
    state: str = "queued"
    progress: float = 0
    error: str = ""
    file: Path | None = None
    cancel: Event = field(default_factory=Event)


def recover_sources(storage):
    sources = {}
    for folder in storage.iterdir():
        if not folder.is_dir() or not re.fullmatch(r"[a-f0-9]{32}", folder.name):
            continue
        files = [path for path in folder.iterdir() if path.is_file() and path.name != "poster.png"]
        if len(files) != 1:
            continue
        try:
            media = probe_video(files[0])
        except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired):
            continue
        poster = folder / "poster.png"
        sources[folder.name] = Source(media, files[0].name, poster if poster.is_file() else None)
    return sources


def create_app(storage, pool, library=None):
    app = Flask(__name__, static_folder="web", static_url_path="/assets")
    app.config["TRUSTED_HOSTS"] = ["127.0.0.1", "localhost"]
    library = Path(library or storage / "library")
    library.mkdir(parents=True, exist_ok=True)
    database = library / "exports.sqlite3"
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS exports (
                id TEXT PRIMARY KEY,
                submitted INTEGER NOT NULL,
                style TEXT NOT NULL,
                filename TEXT NOT NULL,
                guest_name TEXT NOT NULL,
                guest_email TEXT NOT NULL
            )
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS guests (
                id TEXT PRIMARY KEY,
                submitted INTEGER NOT NULL,
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                export_id TEXT UNIQUE
            )
        """)
        connection.execute("""
            UPDATE guests SET export_id = NULL
            WHERE export_id IS NOT NULL AND export_id NOT IN (SELECT id FROM exports)
        """)
    sources = recover_sources(storage)
    jobs = {}
    lock = Lock()

    @app.before_request
    def same_origin():
        origin = request.headers.get("Origin")
        if request.method == "POST" and origin and origin.rstrip("/") != request.host_url.rstrip("/"):
            abort(403)

    @app.get("/")
    def index():
        return redirect("/studio")

    @app.get("/tab")
    def tablet():
        return app.send_static_file("tab.html")

    @app.get("/studio")
    def studio():
        return app.send_static_file("index.html")

    @app.get("/output")
    def output_screen():
        return app.send_static_file("output.html")

    def output_links(job_id, filename):
        return dict(id=job_id, name=filename, video=f"/api/exports/{job_id}/video",
                    download=f"/api/exports/{job_id}/download")

    def guest_details(data, required=False):
        name, email = data.get("name", ""), data.get("email", "")
        if not isinstance(name, str) or len(name.strip()) > 100:
            raise ValueError("Enter a name of up to 100 characters.")
        if not isinstance(email, str) or len(email.strip()) > 254:
            raise ValueError("Enter a valid email address.")
        name, email = name.strip(), email.strip()
        if required and not name:
            raise ValueError("Enter your name.")
        if (required or email) and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
            raise ValueError("Enter a valid email address.")
        return name, email

    @app.post("/api/guests")
    def save_guest():
        data = request.get_json(silent=True)
        data = data if isinstance(data, dict) else {}
        guest_id = data.get("id")
        if not isinstance(guest_id, str) or not re.fullmatch(r"[a-f0-9]{32}", guest_id):
            return jsonify(error="Reload the guest screen and try again."), 400
        try:
            name, email = guest_details(data, required=True)
        except ValueError as error:
            return jsonify(error=str(error)), 400
        with closing(sqlite3.connect(database)) as connection, connection:
            saved = connection.execute("""
                INSERT INTO guests (id, submitted, name, email) VALUES (?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET name = excluded.name, email = excluded.email
                WHERE guests.export_id IS NULL
            """, (guest_id, time.time_ns(), name, email))
        if saved.rowcount == 0:
            return jsonify(error="These details are already attached to a clip."), 409
        return jsonify(state="saved")

    @app.get("/api/guests/<guest_id>")
    def guest_status(guest_id):
        with closing(sqlite3.connect(database)) as connection:
            guest = connection.execute("""
                SELECT guests.export_id, exports.id FROM guests
                LEFT JOIN exports ON guests.export_id = exports.id
                WHERE guests.id = ?
            """, (guest_id,)).fetchone()
        if guest is None:
            abort(404)
        state = "complete" if guest[1] else "attached" if guest[0] else "saved"
        response = jsonify(state=state)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/api/output")
    def latest_output():
        requested = request.args.get("clip")
        with closing(sqlite3.connect(database)) as connection:
            if requested:
                row = connection.execute(
                    "SELECT id, style, filename, submitted FROM exports WHERE id = ?", (requested,)
                ).fetchone()
            else:
                row = connection.execute("""
                    SELECT id, style, filename, submitted FROM exports ORDER BY submitted DESC LIMIT 1
                """).fetchone()
        output = None
        if row is not None:
            job_id, style, filename, _ = row
            if (library / job_id / filename).is_file():
                output = {**output_links(job_id, filename), "style": STYLES[style][0]}
        latest_submission = row[3] if output else 0
        payload = {"output": output}
        with lock:
            active = max(
                ((job_id, job) for job_id, job in jobs.items()
                 if (not requested or job_id == requested)
                 and job.state in ("queued", "rendering") and job.submitted > latest_submission),
                key=lambda entry: entry[1].submitted,
                default=None,
            )
            if active:
                job_id, job = active
                payload["render"] = dict(id=job_id, state=job.state, progress=job.progress,
                                         style=STYLES[job.style][0])
        response = jsonify(payload)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.post("/api/videos")
    def upload():
        incoming = request.files.get("video")
        if incoming is None or not incoming.filename:
            return jsonify(error="Choose a video file."), 400
        video_id = uuid4().hex
        name = Path(incoming.filename.replace("\\", "/")).name
        basename, extension = Path(name).stem, Path(name).suffix
        local_name = (secure_filename(basename) or "video")[:100] + (secure_filename(extension) and "." + secure_filename(extension))
        with TemporaryDirectory(prefix=".upload-", dir=storage) as staging:
            draft = Path(staging) / local_name
            try:
                incoming.save(draft)
                media = probe_video(draft)
                folder = storage / video_id
                folder.mkdir()
                path = folder / local_name
                draft.replace(path)
            except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired):
                return jsonify(error="This file could not be read as a video. Try an MP4 or MOV file."), 422

        media = Video(path, media.duration, media.width, media.height, media.frame_rate)
        poster = folder / "poster.png"
        try:
            image = thumbnail(media)
            if image:
                poster.write_bytes(image)
            else:
                poster = None
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            poster = None

        with lock:
            sources[video_id] = Source(media, name, poster)
        return jsonify(id=video_id, name=name, duration=media.duration, width=media.width,
                       height=media.height, frame_rate=media.frame_rate,
                       video=f"/api/videos/{video_id}/video",
                       poster=f"/api/videos/{video_id}/poster" if poster else None)

    @app.get("/api/videos/<video_id>/video")
    def source_video(video_id):
        with lock:
            source = sources.get(video_id)
        if source is None:
            abort(404)
        return send_file(source.video.path, download_name=source.name, conditional=True)

    @app.get("/api/videos/<video_id>/poster")
    def poster(video_id):
        with lock:
            source = sources.get(video_id)
        if source is None or source.poster is None:
            abort(404)
        return send_file(source.poster, mimetype="image/png")

    def parameters(data):
        with lock:
            source = sources.get(str(data.get("video_id", "")))
        if source is None:
            raise ValueError("Choose a video first.")
        style = data.get("style")
        if not isinstance(style, str) or style not in STYLES:
            raise ValueError("Choose a motion style.")
        try:
            rate = float(data.get("base_rate"))
        except (TypeError, ValueError):
            raise ValueError("Enter a slow-motion factor from 1× to 30×.") from None
        if not math.isfinite(rate) or not 1 <= rate <= 30:
            raise ValueError("Enter a slow-motion factor from 1× to 30×.")
        return source, style, rate

    @app.get("/api/estimate")
    def estimate():
        try:
            source, style, rate = parameters(request.args)
        except ValueError as error:
            return jsonify(error=str(error)), 400
        return jsonify(duration=make_plan(source.video.duration, style, rate).duration)

    @app.post("/api/exports")
    def start_export():
        data = request.get_json(silent=True)
        data = data if isinstance(data, dict) else {}
        try:
            source, style, rate = parameters(data)
            name, email = guest_details(data)
        except ValueError as error:
            return jsonify(error=str(error)), 400

        job_id = uuid4().hex
        submitted = time.time_ns()
        claimed_guest = None
        if not (name or email):
            with closing(sqlite3.connect(database)) as connection, connection:
                connection.execute("BEGIN IMMEDIATE")
                guest = connection.execute("""
                    SELECT id, name, email FROM guests WHERE export_id IS NULL
                    ORDER BY submitted LIMIT 1
                """).fetchone()
                if guest:
                    claimed_guest, name, email = guest
                    connection.execute("UPDATE guests SET export_id = ? WHERE id = ?", (job_id, claimed_guest))
        job = Job(style, submitted)
        with lock:
            jobs[job_id] = job

        def update(**values):
            with lock:
                for key, value in values.items():
                    setattr(job, key, value)

        def render():
            update(state="rendering")
            try:
                path = export_video(source.video, style, rate, library / job_id, job.cancel,
                                    lambda value: update(progress=value))
                with closing(sqlite3.connect(database)) as connection, connection:
                    connection.execute("INSERT INTO exports VALUES (?, ?, ?, ?, ?, ?)",
                                       (job_id, submitted, style, path.name, name, email))
                update(state="ready", file=path)
            except ExportCancelled:
                update(state="cancelled")
            except (RuntimeError, OSError, ValueError, sqlite3.Error) as error:
                update(state="failed", error=str(error)[-1200:])
            finally:
                if claimed_guest is not None and job.state != "ready":
                    with closing(sqlite3.connect(database)) as connection, connection:
                        connection.execute("UPDATE guests SET export_id = NULL WHERE id = ?", (claimed_guest,))

        pool.submit(render)
        return jsonify(id=job_id), 202

    @app.get("/api/exports/<job_id>")
    def status(job_id):
        with lock:
            job = jobs.get(job_id)
            if job is None:
                abort(404)
            payload = dict(state=job.state, progress=job.progress, error=job.error)
            if job.state == "ready":
                payload.update(output_links(job_id, job.file.name))
        return jsonify(payload)

    @app.post("/api/exports/<job_id>/cancel")
    def cancel(job_id):
        with lock:
            job = jobs.get(job_id)
            if job is None:
                abort(404)
            job.cancel.set()
        return "", 204

    @app.get("/api/exports/<job_id>/<action>")
    def result(job_id, action):
        if action not in ("video", "download"):
            abort(404)
        with closing(sqlite3.connect(database)) as connection:
            row = connection.execute("SELECT filename FROM exports WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            abort(404)
        path = library / job_id / row[0]
        if not path.is_file():
            abort(404)
        return send_file(path, mimetype="video/mp4", as_attachment=action == "download",
                         download_name=path.name, conditional=True)

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run Motion Studio in a web browser.")
    parser.add_argument("--port", type=int, default=8767)
    parser.add_argument("--data-dir", type=Path, default=Path(__file__).resolve().parent / "data")
    parser.add_argument("--resume-uploads", type=Path, help="Restore a local upload handoff at startup.")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="motion-studio-web-") as scratch:
        if args.resume_uploads:
            shutil.copytree(args.resume_uploads, scratch, dirs_exist_ok=True)
        with ThreadPoolExecutor(max_workers=2, thread_name_prefix="video-export") as pool:
            create_app(Path(scratch), pool, args.data_dir.resolve()).run(
                host="127.0.0.1", port=args.port, threaded=True
            )
