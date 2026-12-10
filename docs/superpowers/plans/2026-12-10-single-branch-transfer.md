# Transfer delivery work to single

User requested that all capture/registration/email work live on the existing single branch, with local services running there. Main must remain unchanged.

- Original main: 9ffd39e. Original single: 4258e94 (origin/single).
- Previous uncommitted implementation was checkpointed on transfer/slowmo-delivery at 8aa17ae; no commit was added to main.
- Private runtime files and recordings were preserved under ignored local paths. The empty tracked root .env on single is untracked so live secrets remain local.
- Independent capture storage, durable delivery queue, tests, dashboard, and Supabase sender/migrations were transferred intact. The recording orchestration and UI were adapted to single's architecture, preserving its GoPro, soundtrack, and resumable-upload support.
- Root camera/display uses /; tablet Capture -> registration uses /tab. Register collects five fields and never starts a recording. A capture UUID scopes queued processing, registration, and email status.
- Review findings fixed: generation guards for late processing results; replacing old processing runs on UUID changes; stalled TUS requests aborted before retry; manual retries stay in the worker; completed persisted uploads restore cached QR state.
- Checks: 18 backend tests, 11 dashboard tests, all three builds; browser Capture/registration and late-result/reconnect regression checks; synthetic FFmpeg pipeline retained video plus generated soundtrack. No camera capture or new guest email was triggered for verification.
- Supabase and hosted email/dashboard are shared runtime services, independent of the Git checkout. Existing event tables remain untouched.
