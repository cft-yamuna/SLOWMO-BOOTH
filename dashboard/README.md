# Slowmo Booth delivery

This is the separate hosted dashboard. The camera booth stays local. Only the dedicated `slowmo_deliveries`, `slowmo_email_batches`, and `slowmo_email_events` tables are used. Existing event tables are not imported or modified.

## What runs where

- Local booth: videos in `backend/tmp/videos`, gallery metadata in `backend/tmp/gallery.json`, and an uncapped durable upload queue in `backend/tmp/delivery-jobs.json` (paths follow `TMP_DIR`). Keep the PC running to upload local files. Restarting resumes unfinished jobs.
- Supabase `cft-supabase`: `slowmo_deliveries.video_url` holds the uploaded link beside guest details (name, email, phone, city, age), capture_id, registration_complete, and email tracking. The `slowmo-video-email` Edge Function sends up to 100 ready records per invocation. A database cron invokes it every minute, including when the dashboard is closed or the booth is off.
- Private Sites dashboard: server-only Supabase service credentials, no guest or secret data in public assets. Operator APIs require the Sites visitor identity or a server bearer token.

Capture starts recording; after it stops, the entry tablet collects registration while processing/upload run in the background. Register saves details only. The output tablet switches to the email message after 50 seconds. Only registered, ready, unsent delivery records are emailed, including guests who received a QR. Test rows are excluded from production sending and dashboard counts.

## Email status

`pending` is waiting for a video/upload or the next send; `sending` includes temporary retries. `sent` means Resend accepted the request. Signed webhooks update `delivered`, `bounced`, `complained`, or `failed`.

Retries for uncertain requests preserve an immutable payload and idempotency key. After 23 hours, an uncertain outcome moves to `review`: inspect Resend before resending, since provider deduplication lasts only 24 hours. The retry button rebuilds definitively rejected batches using current settings. It never automatically resends bounces, complaints, or already accepted requests.

## Local development

```powershell
npm --prefix dashboard ci
npm --prefix dashboard test
npm --prefix dashboard run build
npm --prefix dashboard run dev
```

Preview binds only to `127.0.0.1:4174` and reads the ignored root `.env`. Preview simulates a signed-in operator; do not expose that development server publicly.

Root `.env` names: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `RESEND_FROM`, `EVENT_NAME`, `EMAIL_WORKER_TOKEN`, and `RESEND_WEBHOOK_SECRET`. Keep that file untracked. Restart the booth backend after changing server configuration. A blank event name produces “Thanks for joining us!” instead of a placeholder.

## Cloud setup

Apply `../supabase/migrations/202612100001_slowmo_delivery.sql`, then `../supabase/migrations/202612100002_capture_registration.sql`, only to the selected project. Configure the function with the prefixed `SLOWMO_*` secrets in `.env.example`; they are separate from secrets used by other functions. Deploy `slowmo-video-email` with JWT verification disabled: the send route checks its own worker token and `/webhook` verifies Resend's signature. Configure Resend's webhook for delivered, bounced, complained, and failed events.

The cron uses Vault secrets named `slowmo_email_project_url` and `slowmo_email_worker_token`. Apply `../supabase/schedule-delivery.sql` after adding them. To pause, set `SLOWMO_EMAIL_SENDING_ENABLED=false` on the Edge Function or deactivate only the `slowmo-video-email-delivery` cron job. No browser must hold a Resend or service-role key.

The Sites source manifest is `.openai/hosting.json`; build output is `dist/server/index.js`. Configure `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `EMAIL_WORKER_TOKEN` as private runtime values before deploying. Preserve owner-only Site access.

## Verification

`../supabase/test-delivery.sql` runs database checks in a transaction and rolls back every fixture. Run it before the local booth begins syncing production data. Unit tests never send emails. The authorized live test was sent separately and marked `is_test=true`.

## Offline captures

`backend/tmp/captures.json` preserves UUID-linked registration and raw render jobs. The existing disk upload queue is uncapped by the display gallery limit. A 100-video offline backlog remains local, resumes processing/uploads when the backend runs, and syncs details/links as connectivity permits. Uploads are serialized; the hosted sender checks every minute and emails up to 100 eligible rows per batch. Registration and upload may finish in either order. Never email a take without completed registration. Keep local recordings and metadata until the uploads finish.

If a QR is not ready after 50 seconds, the white QR box is removed and a large standalone message explains email delivery. Poor-network upload attempts stay queued locally; the worker retries one file at a time, including recovery from expired resumable-upload URLs.
