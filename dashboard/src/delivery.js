const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function emailContent(guest, settings) {
  const invalid = message => Object.assign(new Error(message), { status: 400 });
  let url;
  try { url = new URL(guest.video_url); } catch { throw invalid('Invalid video link'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw invalid('Video link must use HTTPS');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guest.email)) throw invalid('Invalid email address');
  const greeting = `Hi ${guest.name?.trim() || 'there'},`;
  const thanks = settings.event?.trim() ? `Thanks for joining us at ${settings.event.trim()}!` : 'Thanks for joining us!';
  const intro = `${thanks} Your slow-motion video is ready to watch, download, and share.`;
  const closing = 'We hope you had as much fun making it as we did capturing it!';
  return {
    from: settings.from,
    to: [guest.email],
    subject: (settings.testOnly ? '[Test] ' : '') + 'Your slow-motion moment is ready! 🎬',
    text: `${greeting}\n\n${intro}\n\nWatch & Download Your Video\n${url.href}\n\n${closing}\n\nCheers!`,
    html: `<div style="font-family:Helvetica,sans-serif;font-size:16px;line-height:1.7;color:#222;max-width:560px;margin:auto;padding:24px"><p>${escapeHtml(greeting)}</p><p>${escapeHtml(intro)}</p><p style="margin:28px 0"><a href="${escapeHtml(url.href)}" style="background:#222;color:white;padding:14px 20px;text-decoration:none;border-radius:6px;display:inline-block">Watch &amp; Download Your Video</a></p><p>${escapeHtml(closing)}</p><p>Cheers!</p></div>`,
  };
}

export async function processBatch(db, send, settings) {
  const batch = await db.claim(settings);
  if (!batch) return { sent: 0 };
  try {
    const payload = batch.payload ?? await db.prepare(batch.id, batch.guests.map(g => emailContent(g, batch.settings)));
    const result = await send(payload, `slowmo/${batch.id}`);
    if (!Array.isArray(result.data) || result.data.length !== batch.guest_ids.length || result.data.some(r => !r.id)) {
      throw new Error('Uncertain provider response; retrying the same batch');
    }
    await db.complete(batch.id, result.data.map(r => r.id));
    return { sent: result.data.length };
  } catch (error) {
    // A lost response may already have sent mail. Always retry its saved payload/key.
    const retry = !error.status || error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500;
    await db.fail(batch.id, error.message, retry);
    return { sent: 0, error: error.message, retry };
  }
}

export async function sendWithResend(apiKey, payload, key) {
  const response = await fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000),
  });
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.message || `Resend rejected request (${response.status})`), { status: response.status });
  return body;
}

export async function verifyWebhook(body, headers, secret) {
  if (!secret) throw new Error('Webhook is not configured');
  const timestamp = headers.get('svix-timestamp');
  const id = headers.get('svix-id');
  if (!id || !/^\d+$/.test(timestamp ?? '') || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) throw new Error('Invalid webhook timestamp');
  const bytes = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const message = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
  for (const signature of (headers.get('svix-signature') ?? '').split(' ')) {
    const [version, value] = signature.split(',');
    if (version !== 'v1' || !value) continue;
    try {
      if (await crypto.subtle.verify('HMAC', key, Uint8Array.from(atob(value), c => c.charCodeAt(0)), message)) return JSON.parse(body);
    } catch { /* Try another versioned signature, if supplied. */ }
  }
  throw new Error('Invalid webhook signature');
}
