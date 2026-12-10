# Capture before registration

Approved flow: choose motion style and press Capture to run the existing recording behavior. As soon as recording stops, show registration with required name, email, phone, city, and age. Register saves details only. Processing and upload continue independently.

Each capture gets a UUID and deterministic video filename. A disk-backed capture registry stores its raw path, render state, and registration. The entry tablet waits for that capture's registration before offering another Capture. Retried registration requests are idempotent and cannot change another take. On restart, restore the unfinished registration and resume raw clips waiting for processing.

The independent delivery queue registers pending metadata and uploads rendered videos one at a time. Registration can finish before or after rendering/upload; queued metadata changes must reopen completed jobs without another upload, including updates arriving during an in-flight sync. Completed registration cannot be replaced by an older empty sync. Cloud email claims require registration_complete and a ready video_url.

Add capture_id, phone, city, age, registration_complete to slowmo_deliveries only. Existing event tables remain untouched. The dashboard shows registration waiting and the extra details. Existing previously registered delivery records retain their status.

Verification: registration validation, restart and both completion orders, late metadata during sync, 100 offline jobs surviving restart and draining after reconnect, server registration endpoint never recording, frontend Capture/registration sequence, all builds, transactional SQL sender gating. No camera/robot or real guest email is triggered in automated checks.
