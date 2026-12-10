# Video delivery

Approved scope: separate hosted dashboard and sender, local booth, all unsent delivery records. The QR waiting message switches after 30 seconds. Email copy ends with Cheers! Test recipient: iamnevin17@gmail.com. Sender: Slowmo Booth <videos@craftech360.com>, whose domain was verified through Resend.

## Architecture

The local booth persists delivery jobs independently of the capped gallery, retries one upload at a time, and upserts guest metadata without changing email status. Once a video is uploaded, it updates the delivery's video_url. A successful upload never depends on a successful database write. Jobs survive a restart and are marked complete only after both steps succeed. Completed queue records retain URLs for gallery recovery.

A Supabase Edge Function sends ready, unsent delivery records through Resend. A database cron invokes it every minute. Database claims prevent concurrent senders taking the same rows. A stored batch snapshot and idempotency key make network retries repeat the same request. Requests with uncertain outcomes older than 23 hours require operator review, since provider deduplication expires after 24 hours. Permanent failures require manual retry; temporary failures back off. Only the new slowmo_deliveries table is eligible. Existing event tables must not be read for sending or modified.

The separate dashboard project is hosted privately using Sites, with secrets on the server. It shows counts, paginated and searchable delivery records, upload readiness, pending/sending/sent/delivered/failed/review states, video links, timestamps, and errors. Operators can process the pending queue or retry failed requests. No browser receives service-role or Resend credentials. A signed Resend webhook records delivered/bounced outcomes without treating API acceptance as inbox delivery.

## Local behavior

The persistent job queue owns the background upload so uploads are not duplicated. The initial job is durable before upload begins. New recordings remain independent of network operations. Existing gallery metadata is imported once into the queue; files without emails are not mailed. Newly finished cloud-enabled clips show the email fallback after 30 seconds measured from backend completion, including reconnects. The message does not reveal an email address.

## Verification

Tests cover eligibility, frozen retry batches, permanent versus transient failures, uncertain outcomes, idempotency, template escaping, webhook authentication and event order, dashboard authorization, local restart/retry, and preserving successful email states during booth sync. Run both existing builds and the separate dashboard's tests/build. Test one email only to the authorized recipient; do not process real guests during verification. Deployment requires Supabase CLI login and private Site access.

Decision: user explicitly prohibited touching yt-brandcast-motion. Create dedicated slowmo_deliveries, slowmo_email_batches, and slowmo_email_events only; no imports from existing cloud event tables.
