/**
 * Speed-curve renderer for the motion styles (styles.ts).
 *
 * Every style is a playback-speed curve over the recording plus an optional
 * freeze-hold. We turn that into an exact list of output frames, then source
 * each frame:
 *
 *   1. Walk the curve at the output frame rate: each output frame advances the
 *      source clock by `speed / outputFps`, so ramps are exact (no stepping).
 *   2. Frames at real time or faster come straight from the recording (nearest
 *      captured frame). Frames slower than real time come from ONE RIFE pass over
 *      the slow span, interpolated densely enough for its slowest speed.
 *   3. Only the frames actually needed are extracted (rotated + scaled to
 *      portrait), hard-linked into a numbered sequence (holds re-link the same
 *      frame), and encoded once with the hold's flash / grade / logo.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { bus } from './bus.js';
import type { SpeedSegment, StyleDef } from './styles.js';
import {
  nativeVf,
  outputScaleVf,
  PNG_FAST,
  probeFps,
  rifeAvailable,
  runFfmpegSimple,
  runRife,
  stamp,
  videoEncodeArgs,
} from './ffmpeg.js';

interface OutFrame {
  /** Source time on the post-lead-in timeline (seconds). */
  s: number;
  /** Playback speed at this frame. */
  v: number;
}

function speedAt(seg: SpeedSegment, t: number): number {
  if (seg.to === undefined) return seg.from;
  const k = (t - seg.start) / (seg.end - seg.start);
  return seg.from + (seg.to - seg.from) * Math.min(1, Math.max(0, k));
}

/** Output frames for the action part of a style (no hold), on recording time. */
export function planFrames(style: StyleDef, fps: number): Array<{ t: number; v: number }> {
  const out: Array<{ t: number; v: number }> = [];
  const dt = 1 / fps;
  let t = style.segments[0]?.start ?? 0;
  for (const seg of style.segments) {
    if (t < seg.start) t = seg.start;
    while (t < seg.end - 1e-9) {
      const v = speedAt(seg, t);
      out.push({ t, v });
      t += v * dt;
    }
  }
  return out;
}

/** Collapse sorted unique integers into an ffmpeg `select` expression. */
function selectExpr(indices: number[]): string {
  const terms: string[] = [];
  for (let i = 0; i < indices.length; ) {
    let j = i;
    while (j + 1 < indices.length && indices[j + 1] === indices[j] + 1) j++;
    // Commas are safe: the whole expression is single-quoted in the filtergraph.
    terms.push(i === j ? `eq(n,${indices[i]})` : `between(n,${indices[i]},${indices[j]})`);
    i = j + 1;
  }
  return terms.join('+');
}

async function linkOrCopy(src: string, dst: string): Promise<void> {
  try {
    await fs.promises.link(src, dst);
  } catch {
    await fs.promises.copyFile(src, dst);
  }
}

const pad = (n: number) => String(n).padStart(8, '0');

export async function renderStyle(
  rawPath: string,
  outPath: string,
  style: StyleDef,
  duration: number,
  leadIn: number,
): Promise<void> {
  const outFps = config.outputFps;
  const srcFps = await probeFps(rawPath);
  const lastIdx = Math.max(0, Math.floor(duration * srcFps) - 1);
  const lastTime = lastIdx / srcFps;

  // 1) Output frame plan, shifted onto the post-lead-in timeline. Frames before
  //    footage exists (color bars ran long) or after it ends (stopped early) are
  //    dropped.
  const shift = config.timelineOffset - leadIn;
  const frames: OutFrame[] = planFrames(style, outFps)
    .map(({ t, v }) => ({ s: t + shift, v }))
    .filter((f) => f.s >= 0 && f.s <= lastTime);
  if (frames.length < 2) {
    throw new Error('The recording ended before the action started. Please let it run to the end.');
  }

  // 2) Slow span -> one RIFE pass, dense enough for the slowest speed in it.
  const useRife = rifeAvailable();
  if (!useRife) console.warn(`[style] RIFE not found at "${config.rifeBin}" — slow sections will be frame-held.`);
  const slow = useRife ? frames.filter((f) => f.v < 1 - 1e-6) : [];
  let dense: { i0: number; n: number; m: number } | null = null;
  if (slow.length) {
    const i0 = Math.max(0, Math.floor(slow[0].s * srcFps));
    const i1 = Math.min(lastIdx, Math.ceil(slow[slow.length - 1].s * srcFps));
    const n = i1 - i0 + 1;
    if (n >= 2) {
      const minV = Math.min(...slow.map((f) => f.v));
      const density = outFps / minV; // interpolated frames per source second
      dense = { i0, n, m: Math.max(2, Math.ceil((n * density) / srcFps)) };
    }
  }
  const inDense = (f: OutFrame) => dense !== null && f.v < 1 - 1e-6;

  // 3) Source frames to extract: the whole dense span + each real-time pick.
  const need = new Set<number>();
  if (dense) for (let i = dense.i0; i < dense.i0 + dense.n; i++) need.add(i);
  const pick = (f: OutFrame) => Math.min(lastIdx, Math.max(0, Math.round(f.s * srcFps)));
  for (const f of frames) if (!inDense(f)) need.add(pick(f));
  const indices = [...need].sort((a, b) => a - b);

  const jobDir = path.join(config.tmpDir, 'style', `${stamp()}_${process.pid}`);
  const srcDir = path.join(jobDir, 'src');
  const rifeIn = path.join(jobDir, 'rife_in');
  const rifeOut = path.join(jobDir, 'rife_out');
  const seqDir = path.join(jobDir, 'seq');
  for (const d of [srcDir, rifeIn, rifeOut, seqDir]) fs.mkdirSync(d, { recursive: true });

  const timings: string[] = [];
  let tMark = Date.now();
  const lap = (label: string) => {
    const now = Date.now();
    timings.push(`${label} ${((now - tMark) / 1000).toFixed(1)}s`);
    tMark = now;
  };

  try {
    bus.status({ type: 'status', message: 'Preparing frames...', progress: 18 });
    await runFfmpegSimple([
      '-y',
      ...(leadIn > 0 ? ['-ss', leadIn.toFixed(3)] : []),
      '-i', rawPath,
      // Native size (no upscale yet): RIFE and PNG I/O handle 2.25x fewer
      // pixels for a 720p feed; the final encode scales to the output size.
      '-vf', `select='${selectExpr(indices)}',${nativeVf()}`,
      '-fps_mode', 'passthrough',
      '-frames:v', String(indices.length),
      ...PNG_FAST,
      path.join(srcDir, '%08d.png'),
    ]);
    const srcFile = new Map<number, string>();
    indices.forEach((idx, k) => srcFile.set(idx, path.join(srcDir, `${pad(k + 1)}.png`)));
    lap('extract');

    if (dense) {
      for (let k = 0; k < dense.n; k++) {
        await linkOrCopy(srcFile.get(dense.i0 + k)!, path.join(rifeIn, `${pad(k + 1)}.png`));
      }
      console.log(`[style] ${style.id}: RIFE ${dense.n} -> ${dense.m} frames`);
      await runRife(rifeIn, rifeOut, dense.m);
      lap('rife');
    }

    // 4) Assemble the numbered output sequence (+ hold).
    bus.status({ type: 'status', message: 'Applying motion effect...', progress: 88 });
    const seq: string[] = frames.map((f) => {
      if (inDense(f) && dense) {
        // RIFE output j sits at input position j * n / m.
        const pos = f.s * srcFps - dense.i0;
        const j = Math.min(dense.m - 1, Math.max(0, Math.round((pos * dense.m) / dense.n)));
        return path.join(rifeOut, `${pad(j + 1)}.png`);
      }
      return srcFile.get(pick(f))!;
    });
    const actionFrames = seq.length;
    if (style.hold) {
      const last = seq[seq.length - 1];
      for (let k = 0; k < Math.round(style.hold.seconds * outFps); k++) seq.push(last);
    }
    for (let k = 0; k < seq.length; k++) {
      await linkOrCopy(seq[k], path.join(seqDir, `${pad(k + 1)}.png`));
    }
    lap('link');

    // 5) Final encode with the hold effects.
    bus.status({ type: 'status', message: 'Optimizing video quality...', progress: 93 });
    const t0 = (actionFrames / outFps).toFixed(3);
    const inputs = ['-framerate', String(outFps), '-start_number', '1', '-i', path.join(seqDir, '%08d.png')];
    let graph = '[0:v]';
    const fx: string[] = [outputScaleVf()];
    if (style.hold?.flash) {
      // Light burst that decays over 0.35s, then a punchier grade + vignette
      // for the rest of the hold.
      fx.push(
        `eq=brightness='if(between(t,${t0},${t0}+0.35),0.45*(1-(t-${t0})/0.35),0)'` +
          `:contrast='if(gte(t,${t0}),1.12,1)':saturation='if(gte(t,${t0}),1.25,1)':eval=frame`,
        `vignette=angle=PI/5:enable='gte(t,${t0})'`,
      );
    }
    graph += fx.join(',');
    const logo = style.hold?.brand && config.brandLogo && fs.existsSync(config.brandLogo) ? config.brandLogo : '';
    if (logo) {
      inputs.push('-loop', '1', '-framerate', String(outFps), '-i', logo);
      const W = config.outputWidth;
      graph +=
        `[base];[1:v]scale=${Math.round(W * 0.5)}:-1,format=rgba,fade=in:st=${t0}:d=0.4:alpha=1[logo];` +
        `[base][logo]overlay=(W-w)/2:H-h-160:shortest=1:enable='gte(t,${t0})'`;
    }
    graph += '[out]';

    await runFfmpegSimple([
      '-y',
      ...inputs,
      '-filter_complex', graph,
      '-map', '[out]',
      '-r', String(outFps),
      ...videoEncodeArgs('output'),
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outPath,
    ]);
    lap('encode');
    console.log(
      `[style] ${style.id}: ${seq.length} frames (${(seq.length / outFps).toFixed(1)}s) from ` +
        `${indices.length} source frames${style.hold ? `, ${style.hold.seconds}s hold` : ''} — ${timings.join(', ')}`,
    );
  } finally {
    fs.promises.rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
