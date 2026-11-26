/**
 * SlowMo Booth backend entry point.
 *
 * Express for the REST API + a WebSocket server (on the same HTTP server) that
 * pushes live processing status to the frontend's Processing screen.
 */
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from './config.js';
import { router } from './routes.js';
import { bus, type StatusEvent } from './bus.js';
import { getSession } from './session.js';
import { usableCodec } from './ffmpeg.js';

const app = express();
app.use(cors());
app.use(express.json());
app.use('/api', router);

// Friendly root.
app.get('/', (_req, res) => {
  res.type('text/plain').send('SlowMo Booth backend is running. API is under /api');
});

const server = http.createServer(app);

// --- WebSocket: keep all three booth screens in sync ----------------------
// Every screen (entry tablet / camera laptop / output tablet) renders purely
// from the session snapshots broadcast here, so they never drift apart. A screen
// that connects or reloads mid-take gets the current snapshot immediately.
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (socket) => {
  socket.send(JSON.stringify({ type: 'hello', message: 'connected' }));
  socket.send(JSON.stringify({ type: 'session', session: getSession() }));
});

function broadcast(payload: unknown) {
  const json = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(json);
  }
}
// Raw pipeline progress (kept for debugging and any older client).
bus.on('status', (event: StatusEvent) => broadcast(event));
// The snapshot the three screens actually drive themselves from.
bus.on('session', (session: unknown) => broadcast({ type: 'session', session }));

// Probe the encoders now rather than stalling the first take.
usableCodec(config.recordVcodec);
usableCodec(config.outputVcodec);

server.listen(config.port, () => {
  console.log(`\n  🎬  SlowMo Booth backend`);
  console.log(`  →  HTTP/API : http://localhost:${config.port}/api`);
  console.log(`  →  WebSocket: ws://localhost:${config.port}/ws`);
  console.log(`  →  Capture  : ${config.captureInputFormat} / "${config.captureDevice}"`);
  console.log(`  →  Output   : ${config.outputWidth}x${config.outputHeight}, ${config.slowFactor}x slow-mo (${config.slowDuration}s window, ${config.normalHead}s in)`);
  console.log(`  →  Screens  : entry / camera / output — open the frontend and pick a role\n`);
});

// Don't let an unexpected async error take the whole booth down mid-event.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});
