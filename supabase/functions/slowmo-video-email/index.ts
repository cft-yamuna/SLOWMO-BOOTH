// @ts-nocheck -- shared browser/Worker-compatible JavaScript is bundled by Deno.
import { database } from '../../../dashboard/src/database.js';
import { processBatch, sendWithResend, verifyWebhook } from '../../../dashboard/src/delivery.js';

// Prefix custom secrets so this function cannot alter another event's sender.
const env = {
  SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
  SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  RESEND_API_KEY: Deno.env.get('SLOWMO_RESEND_API_KEY'),
  RESEND_FROM: Deno.env.get('SLOWMO_EMAIL_FROM'),
  EVENT_NAME: Deno.env.get('SLOWMO_EVENT_NAME'),
  EMAIL_WORKER_TOKEN: Deno.env.get('SLOWMO_EMAIL_WORKER_TOKEN'),
  EMAIL_SENDING_ENABLED: Deno.env.get('SLOWMO_EMAIL_SENDING_ENABLED'),
  RESEND_WEBHOOK_SECRET: Deno.env.get('SLOWMO_RESEND_WEBHOOK_SECRET'),
};
const db = database(env);
const json = (value, status = 200) => Response.json(value, { status });

Deno.serve(async request => {
  if (request.method !== 'POST') return json({ error: 'POST required' }, 405);
  const path = new URL(request.url).pathname;
  try {
    if (path.endsWith('/webhook')) {
      let event;
      try { event = await verifyWebhook(await request.text(), request.headers, env.RESEND_WEBHOOK_SECRET); }
      catch { return json({ error: 'Invalid webhook' }, 401); }
      if (['email.delivered', 'email.bounced', 'email.complained', 'email.failed'].includes(event.type)) {
        await db.rpc('slowmo_record_email_event', {
          p_event_id: request.headers.get('svix-id'), p_message_id: event.data.email_id,
          p_type: event.type, p_at: event.created_at,
        });
      }
      return json({ received: true });
    }
    if (!env.EMAIL_WORKER_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.EMAIL_WORKER_TOKEN}`) return json({ error: 'Unauthorized' }, 401);
    if (env.EMAIL_SENDING_ENABLED !== 'true') return json({ sent: 0, paused: true });
    return json(await processBatch(db, (payload, key) => sendWithResend(env.RESEND_API_KEY, payload, key), {
      from: env.RESEND_FROM || 'Slowmo Booth <videos@craftech360.com>', event: env.EVENT_NAME || '', testOnly: path.endsWith('/test'),
    }));
  } catch (error) {
    console.error('Email worker failed:', error.message);
    return json({ error: 'Email processing failed; pending work is retained.' }, 503);
  }
});
