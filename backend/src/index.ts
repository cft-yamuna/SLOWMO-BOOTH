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
import { router, getResetVersion, getTabletCaptureEvent } from './routes.js';
import { bus, type StatusEvent } from './bus.js';
import { startSessionDelivery } from './single-session.js';

const app = express();
startSessionDelivery();
app.use(cors());
app.use(express.json());
app.use('/api', router);

// Friendly root.
app.get('/', (_req, res) => {
  res.type('text/plain').send('SlowMo Booth backend is running. API is under /api');
});

const server = http.createServer(app);

// --- WebSocket: broadcast processing status to every connected client ------
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (socket) => {
  socket.send(JSON.stringify({ type: 'hello', message: 'connected', resetVersion: getResetVersion() }));
  const capture = getTabletCaptureEvent();
  if (capture) socket.send(JSON.stringify(capture));
  const processing = bus.latestProcessingStatus;
  if (processing) socket.send(JSON.stringify(processing));
});

function broadcast(event: StatusEvent) {
  const payload = JSON.stringify(event);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
}
bus.on('status', broadcast);

server.listen(config.port, () => {
  console.log(`\n  🎬  SlowMo Booth backend`);
  console.log(`  →  HTTP/API : http://localhost:${config.port}/api`);
  console.log(`  →  WebSocket: ws://localhost:${config.port}/ws`);
  console.log(`  →  Capture  : ${config.captureInputFormat} / "${config.captureDevice}"`);
  console.log(`  →  Output   : ${config.outputWidth}x${config.outputHeight}, ${config.slowFactor}x slow-mo (${config.slowDuration}s window starting at ${config.slowStart}s)\n`);
});

// Don't let an unexpected async error take the whole booth down mid-event.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});
