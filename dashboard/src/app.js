const byId = id => document.getElementById(id);
let page = 0, total = 0, activeRequest, busy = false;
const statusLabels = { pending: 'Pending', sending: 'Sending / retrying', sent: 'Sent', delivered: 'Delivered', failed: 'Failed', bounced: 'Bounced', complained: 'Complained', review: 'Needs review' };
const date = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
function message(text, error = false) { byId('message').textContent = text; byId('message').className = 'message' + (error ? ' error' : ''); }
function cell(text, className) { const node = document.createElement('td'); node.textContent = text; if (className) node.className = className; return node; }

function renderRows(rows) {
  const body = byId('records'); body.replaceChildren();
  if (!rows.length) { const row = document.createElement('tr'), empty = cell('No videos match this view. New booth recordings appear after their details sync.', 'empty'); empty.colSpan = 6; row.append(empty); body.append(row); return; }
  for (const item of rows) {
    const row = document.createElement('tr'), guest = cell('');
    const name = document.createElement('span'), email = document.createElement('span');
    name.className = 'guest-name'; name.textContent = item.name || 'Guest';
    email.className = 'guest-email'; email.textContent = item.email || 'No email provided'; guest.append(name, email);
    const video = cell('Awaiting upload', 'secondary');
    try { const url = new URL(item.video_url); if (url.protocol === 'https:') { const link = document.createElement('a'); link.href = url.href; link.textContent = 'View video'; link.target = '_blank'; link.rel = 'noopener noreferrer'; video.replaceChildren(link); } } catch { /* No cloud video yet. */ }
    const status = cell(item.registration_complete === false ? 'Awaiting registration' : statusLabels[item.email_status] || item.email_status, 'status ' + item.email_status);
    const detailCell = cell(''), details = document.createElement('details'), summary = document.createElement('summary');
    details.className = 'file-details'; summary.textContent = item.email_last_error ? 'View error' : 'Video details'; details.append(summary);
    for (const text of [item.filename, item.phone ? `Phone: ${item.phone}` : '', item.city ? `City: ${item.city}` : '', item.age != null ? `Age: ${item.age}` : '', item.capture_id ? `Capture: ${item.capture_id}` : '', item.style ? `Style: ${item.style}` : '', item.resend_email_id ? `Resend ID: ${item.resend_email_id}` : '', item.email_last_error || '', item.email_status === 'review' ? 'Check this batch in Resend before resending. Its outcome could not be confirmed.' : '']) {
      if (text) { const p = document.createElement('p'); p.textContent = text; details.append(p); }
    }
    detailCell.append(details); row.append(guest, cell(date(item.created_at), 'date'), video, status, cell(date(item.email_sent_at), 'date'), detailCell); body.append(row);
  }
}

async function load() {
  activeRequest?.abort(); activeRequest = new AbortController();
  const controller = activeRequest;
  const params = new URLSearchParams({ page, search: byId('search').value.trim(), status: byId('status').value });
  try {
    const response = await fetch('/api/overview?' + params, { signal: controller.signal });
    const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Could not load delivery records.');
    for (const [key, value] of Object.entries(data.counts)) { if (byId(key)) byId(key).textContent = Number(value).toLocaleString(); }
    total = data.filtered_total; renderRows(data.rows);
    byId('result-count').textContent = total ? `${page * 50 + 1}–${Math.min((page + 1) * 50, total)} of ${total} videos` : '0 videos';
    byId('previous').disabled = page === 0; byId('next').disabled = (page + 1) * 50 >= total;
    byId('updated').textContent = `Last refreshed ${new Date().toLocaleTimeString()}`;
    if (!busy) message('');
  } catch (error) { if (error.name !== 'AbortError') message(error.message + ' Retrying on the next refresh.', true); }
}

async function action(path, label) {
  if (busy) return;
  busy = true; byId('process').disabled = true; byId('retry').disabled = true; message(label);
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const result = await response.json(); if (!response.ok || result.error) throw new Error(result.error || 'Request failed');
    await load();
    message(result.paused ? 'Automatic email sending is paused in the sender configuration.' : result.retried !== undefined ? `${result.retried} failed emails queued for retry.` : `${result.sent} emails accepted by Resend. Remaining work stays in the queue.`);
  } catch (error) { message(error.message, true); }
  finally { busy = false; byId('process').disabled = false; byId('retry').disabled = false; }
}

byId('filters').addEventListener('submit', event => { event.preventDefault(); page = 0; load(); });
byId('status').addEventListener('change', () => { page = 0; load(); });
byId('refresh').addEventListener('click', load);
byId('previous').addEventListener('click', () => { page = Math.max(0, page - 1); load(); });
byId('next').addEventListener('click', () => { page++; load(); });
byId('process').addEventListener('click', () => action('/api/process', 'Sending the next batch…'));
byId('retry').addEventListener('click', () => action('/api/retry', 'Queuing failed batches for retry…'));
load(); setInterval(load, 15_000);
