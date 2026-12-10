# Video delivery implementation plan

> Execution: inline. Spec: ../specs/2026-12-10-video-delivery-design.md.

**Goal:** Resume booth uploads and email every ready, unsent video, with a private hosted dashboard.

**Architecture:** Local persistent upload jobs sync guests to Supabase. Database claims and frozen batches feed a hosted Supabase sender. A private Sites Worker serves the dashboard and proxies authorized operator actions.

**Tech stack:** Existing TypeScript booth, PostgreSQL RPC/cron, Deno Edge Function, vanilla dashboard, Worker ESM, Node test runner and esbuild.

## Tasks and verification

- [x] Write `dashboard/test/delivery.test.js`, exercising `emailContent`, `processBatch`, and verified webhook handling. Run `node --test dashboard/test/*.test.js` and observe missing implementation, then implement `dashboard/src/delivery.js` and `database.js` until green. Retrying a batch must reuse its ID and immutable payload; only accepted emails become sent. Invalid links, signature failures, and permanent errors must not be retried automatically.
- [x] Add `supabase/migrations/202612100001_slowmo_delivery.sql`: email tracking columns, stored batches, service-only claims/completion/retry/webhook/statistics RPCs, and atomic row locking. Preserve all existing guest rows. Add `supabase/functions/slowmo-video-email/index.ts` and `supabase/config.toml`; require a worker secret for sends and signed webhooks for delivery events. Schedule one invocation per minute using database Vault secrets.
- [x] Write `backend/test/delivery.test.ts` for durable jobs surviving restart, failed sync retaining a completed upload URL, and retry without resending email fields. Run `npm --prefix backend test`, then implement `backend/src/delivery.ts` and `delivery-queue.ts`. Integrate job persistence and serialized uploads in session/ffmpeg, start worker in index, and expose only fallback eligibility to the booth UI. Build backend/frontend.
- [x] Write `dashboard/test/worker.test.js` for protected APIs and pagination/filter validation; observe failures. Implement `dashboard/src/worker.js`, `index.html`, `app.js`, and `style.css`, build with esbuild to `dist/server/index.js`, and verify no secrets appear in browser assets. Preview dashboard and inspect desktop/mobile where supported.
- [x] Deploy reviewed SQL and Edge Function using CLI login, configure server-only secrets, register Resend webhook, then publish private dashboard via Sites. Send one marked test email to iamnevin17@gmail.com without claiming any real guest rows. Verify provider acceptance and database/readback.
- [x] Review the full diff, run tests and all three builds, request one fresh code review, fix material findings, and report deployed URL and verified limitations.

## Execution ledger

- User authorized the full dashboard and sender on 2026-12-10 and authorized the test recipient.
- Existing root `.env` uses a nonstandard Resend label; normalize its key locally and ignore it. Existing backend `.env` is already tracked; do not add new secrets there.
- Existing Supabase key is anon; CLI login is required to install schema and obtain server credentials. Anonymous access must not grant email-queue operations.
- Work remains in the user-selected checkout. No worktree creation or commits are necessary for the booth changes; Sites maintains its own source repository.

Decision: user explicitly prohibited touching yt-brandcast-motion. Create dedicated slowmo_deliveries, slowmo_email_batches, and slowmo_email_events only; no imports from existing cloud event tables.

Verification completed:
- 5 local queue tests and 11 cloud/dashboard tests pass; all three builds pass.
- Transactional SQL checks pass and roll back their fixtures. Anonymous access is denied.
- Reviewer found restart notification, concurrent webhook, and definitive rejection recovery issues; all fixed and re-reviewed.
- One authorized test email to iamnevin17@gmail.com was accepted, then marked delivered by the verified Resend webhook.
- New-only cron slowmo-video-email-delivery is enabled every minute; own worker HTTP responses are 200.
- Desktop/mobile browser checks pass with no JavaScript errors; mobile body fits the viewport.
- Private dashboard published at https://slowmo-booth-delivery.ravi-ramp36.chatgpt.site and hosted API verified.
- Production row count remains zero. Existing cloud event tables have not been imported or changed.
- Local booth must restart to load its new build and root secrets; capture hardware was not exercised.
- Booth UI browser check verified the email fallback is hidden before 30 seconds, visible after the cutoff, and replaced by the QR when a late upload finishes.
