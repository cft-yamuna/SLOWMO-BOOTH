// Ad-hoc integration test for the RIFE slow-mo pipeline.
// Runs the real processPipeline on an existing raw clip and reports timing.
import { processPipeline } from './dist/ffmpeg.js';
import { bus } from './dist/bus.js';

const raw = process.argv[2];
if (!raw) { console.error('usage: node test-rife.mjs <raw.mp4>'); process.exit(1); }

let last = 0;
bus.on('status', (e) => {
  if (e.type === 'status' && e.progress !== last) { last = e.progress; process.stdout.write(`  ${e.progress}% ${e.message}\n`); }
  if (e.type === 'done') console.log(`DONE -> ${e.filename}`);
  if (e.type === 'error') console.log(`ERROR -> ${e.message}`);
});

const t0 = Date.now();
await processPipeline(raw, 'rifetest');
console.log(`\nTotal processing time: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
