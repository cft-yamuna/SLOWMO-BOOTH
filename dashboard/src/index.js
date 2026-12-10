import { handleRequest, isOperator } from './worker.js';
import html from './index.html';
import css from './style.css';
import script from './app.js?text';

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/')) return handleRequest(request, env);
    if (!isOperator(request, env)) return new Response('Sign in through Sites to access this private dashboard.', { status: 401 });
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'" };
    if (path === '/app.js') return new Response(script, { headers: { ...headers, 'Content-Type': 'application/javascript; charset=utf-8' } });
    if (path === '/style.css') return new Response(css, { headers: { ...headers, 'Content-Type': 'text/css; charset=utf-8' } });
    if (path !== '/') return new Response('Not found', { status: 404 });
    return new Response(html, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
  },
};
