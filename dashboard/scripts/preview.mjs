import http from 'node:http';
import fs from 'node:fs';
import worker from '../dist/server/index.js';

const env = {};
for (const line of fs.readFileSync('../.env', 'utf8').split(/\r?\n/)) {
  const match = line.match(/^([A-Z_]+)=(.*)$/); if (match) env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
}
http.createServer(async (req, res) => {
  try {
    const headers = new Headers(req.headers); headers.set('oai-authenticated-user-id', 'local-preview');
    const body = []; for await (const part of req) body.push(part);
    const request = new Request(`http://127.0.0.1:4174${req.url}`, { method: req.method, headers, ...(body.length ? { body: Buffer.concat(body) } : {}) });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch { res.writeHead(500); res.end('Preview request failed'); }
}).listen(4174, '127.0.0.1', () => console.log('Dashboard preview: http://127.0.0.1:4174'));
