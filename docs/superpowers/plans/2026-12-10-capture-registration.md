# Capture before registration implementation plan

**Goal:** Separate Capture and Register, retain all guest fields with the correct video, and recover an offline backlog.

**Architecture:** Persistent capture records bridge recording, asynchronous rendering, registration, and upload jobs. The dedicated Supabase delivery row is sendable only after registration and upload complete.

- [x] Add failing tests in backend/test/capture.test.ts for registration validation, durable IDs, both registration/render orders, and restart recovery. Implement backend/src/captures.ts.
- [x] Add queue regression tests for uploads finishing before registration, metadata updates during sync, waiting renders, and 100 offline jobs. Implement metadata revisions and update support in delivery-queue.ts and delivery.ts.
- [x] Integrate capture IDs and registration phase in session.ts; add register-only HTTP endpoint and Capture-only start endpoint behavior. Resume persistent raw render jobs on startup. Use deterministic output filename in ffmpeg.ts.
- [x] Update EntryScreen.tsx, api.ts, types.ts, CameraScreen.tsx, and role descriptions for Capture then registration. Verify browser interactions with mocked hardware APIs.
- [x] Add dedicated-table migration 202612100002_capture_registration.sql with phone/city/age/capture_id and registration_complete gating; preserve previous sender states and protect against stale metadata. Apply via authorized CLI to cft-supabase only. Run transactional SQL checks.
- [x] Update dashboard details and registration state, build/test, and privately republish existing Site. Run final review, tests and builds. Explain the 100-video offline/reconnect behavior and limits.

## Ledger

- User approved the proposed Capture -> recording -> registration flow and requested implementation.
- Existing uncommitted delivery work belongs to this conversation and must be preserved.
- Only dedicated slowmo_* tables may change; yt-brandcast-motion, guests, and booth_videos remain untouched.
- Registration is required before offering the next Capture on the entry tablet; rendering/upload never block registration.
- Phone accepts international punctuation with 7–15 digits. City and age are required; age is an integer from 1 to 120.

## Verification results

- 15 backend and 11 dashboard tests pass; backend, frontend, and dashboard builds pass.
- Browser verification: Capture sends only a style; registration appears after stop; Register submits all five fields and does not trigger another take; unfinished registration survives a page reload; mobile layout fits without horizontal overflow.
- Database transactional checks pass for upload-before-registration gating, stale metadata protection, all new guest fields, and a 100-record offline backlog being claimed once after links become ready. Existing sender tests still pass. Fixtures roll back; no guest emails were sent during this change.
- Fresh code review found no important issues.
- Private dashboard updated at https://slowmo-booth-delivery.ravi-ramp36.chatgpt.site, with awaiting-registration filter and phone/city/age details.
- Only dedicated delivery schema changed; existing event tables remain untouched. Restart the local booth and refresh its screens to activate the local code. Camera/robot hardware was not activated by verification.
