import { database } from './database.js';

const statuses = new Set(['all', 'upload_pending', 'registration_pending', 'pending', 'sending', 'sent', 'delivered', 'failed', 'bounced', 'complained', 'review']);
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export function isOperator(request, env) {
  // Sites enforces owner-private access and supplies the visitor identity header.
  return Boolean(request.headers.get('oai-authenticated-user-id')) || Boolean(env.EMAIL_WORKER_TOKEN && request.headers.get('Authorization') === `Bearer ${env.EMAIL_WORKER_TOKEN}`);
}

export async function handleRequest(request, env) {
  if (!isOperator(request, env)) return json({ error: 'Sign in to access this dashboard.' }, 401);
  const url = new URL(request.url);
  if (request.method === 'POST' && request.headers.get('Origin') !== url.origin && request.headers.get('Authorization') !== `Bearer ${env.EMAIL_WORKER_TOKEN}`) return json({ error: 'Invalid request origin' }, 403);
  const db = database(env);
  try {
    if (request.method === 'GET' && url.pathname === '/api/overview') {
      const page = Number(url.searchParams.get('page') ?? 0);
      const search = url.searchParams.get('search') ?? '';
      const status = url.searchParams.get('status') ?? 'all';
      if (!Number.isSafeInteger(page) || page < 0 || page > 100_000 || search.length > 120 || !statuses.has(status)) return json({ error: 'Invalid filter or page' }, 400);
      return json(await db.rpc('slowmo_delivery_overview', { p_page: page, p_search: search, p_status: status }));
    }
    if (request.method === 'POST' && url.pathname === '/api/retry') {
      return json({ retried: await db.rpc('slowmo_retry_failed_emails') });
    }
    if (request.method === 'POST' && url.pathname === '/api/process') {
      const response = await fetch(`${env.SUPABASE_URL}/functions/v1/slowmo-video-email`, {
        method: 'POST', headers: { Authorization: `Bearer ${env.EMAIL_WORKER_TOKEN}`, 'Content-Type': 'application/json' },
        body: '{}', signal: AbortSignal.timeout(50_000),
      });
      const body = await response.json();
      return json(body, response.status);
    }
    return json({ error: 'Not found' }, 404);
  } catch {
    return json({ error: 'Could not reach the delivery service. Your pending work is retained.' }, 503);
  }
}
