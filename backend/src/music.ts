const SAMPLE_RATE = 44_100;
const TAU = 2 * Math.PI;

/** Create a short instrumental cue timed to the rendered video's sections. */
export function createSoundtrack(duration: number, slowStart: number, slowEnd: number): Buffer {
  const samples = new Float32Array(Math.round(duration * SAMPLE_RATE));

  function note(start: number, length: number, midi: number, gain: number) {
    const first = Math.round(start * SAMPLE_RATE);
    const count = Math.min(Math.round(length * SAMPLE_RATE), samples.length - first);
    const radians = TAU * 440 * 2 ** ((midi - 69) / 12) / SAMPLE_RATE;

    for (let i = 0; i < count; i++) {
      const envelope = Math.min(1, i / 440, (count - i) / 2200) * Math.exp(-2 * i / count);
      const phase = i * radians;
      samples[first + i] += gain * envelope * (Math.sin(phase) + 0.22 * Math.sin(phase * 2));
    }
  }

  function pulse(start: number) {
    const first = Math.round(start * SAMPLE_RATE);
    const count = Math.min(Math.round(0.2 * SAMPLE_RATE), samples.length - first);
    for (let i = 0; i < count; i++) {
      const time = i / SAMPLE_RATE;
      const phase = TAU * (48 * time + 0.65 * (1 - Math.exp(-55 * time)));
      samples[first + i] += 0.24 * Math.sin(phase) * Math.min(1, i / 130) * Math.exp(-24 * time);
    }
  }

  function groove(start: number, end: number) {
    const melody = [64, 67, 71, 74, 67, 71, 76, 74];
    const step = 0.25;
    for (let i = 0; start + i * step < end; i++) {
      const time = start + i * step;
      note(time, Math.min(0.38, end - time), melody[i % melody.length], 0.13);
      if (i % 2 === 0) pulse(time);
      if (i % 4 === 0) note(time, Math.min(0.75, end - time), i % 8 === 0 ? 40 : 43, 0.2);
    }
  }

  groove(0, slowStart);
  if (slowEnd > slowStart) {
    // A soft downbeat opens the slow section, followed by a sustained chord
    // and a sparse melody. The quicker beat resumes with normal-speed video.
    pulse(slowStart);
    const length = slowEnd - slowStart;
    for (const pitch of [45, 57, 64, 67, 71]) note(slowStart, length, pitch, 0.07);
    for (const [index, pitch] of [76, 74, 71, 67].entries()) {
      const offset = length * index / 4;
      note(slowStart + offset, Math.min(1.25, length - offset), pitch, 0.2);
    }
  }
  groove(slowEnd, duration);

  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const fade = Math.min(1, i / (0.06 * SAMPLE_RATE), (samples.length - 1 - i) / (0.3 * SAMPLE_RATE));
    const sample = Math.max(-1, Math.min(1, samples[i] * fade));
    wav.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  return wav;
}
