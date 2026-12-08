---
name: AI Guard privacy and alert guardrails
description: Product constraints for local camera processing, event review, and security notifications.
---

- The initial target is one MacBook camera facing an entryway, with a responsive web dashboard.
- The owner confirmed that the intended camera framing includes the full body and doorway.
- Camera frames and pose processing should remain on the local device. Stick-figure display reduces exposure but is not guaranteed anonymization.
- Save an event clip only after the owner approves that event. Keep unapproved clips temporary and local.
- The owner requires automatic SMS after two distinct flagged movement bursts within 30 seconds, with no per-alert approval. The accepted proposal requires quiet separation, a five-minute repeat limit, and one-time arming. Do not automatically contact emergency services.
- Repeated instances of the same action count toward the two flags: the owner's example is kicking the door for two seconds, then kicking again one second later. Do not require different action types. Keep two flags for now; consider three or four only after gathering patterns from real break-in footage.
- The owner selected Twilio instead of OneSignal for SMS.
- The owner chose Twilio trial SMS for testing instead of buying a sender number for now. Trial preset messages are not custom AI Guard security warnings.
- Live clips are recorded from the composited privacy canvas (room downsampled and dimmed, detected people overwritten by dilated silhouettes, stick figure on top), never from the raw camera stream. The owner requested this "erase human pixels before saving" pipeline. A YOLO threat/object detector was proposed but not built: there is no trained object model yet.
- Break-glass raw buffer (owner decision 2026-12-08): keep raw camera video encrypted on the local device for 24 hours, then delete it automatically; only the owner can unlock it. This is an explicit exception to "privacy canvas only" and approval-only saving, for evidence (masked-only video cannot identify an intruder for police). Unlocking is the owner's choice, never gated on the AI "verifying" a threat. No audio. Raw video never goes to the cloud or the server. Event-only (owner decision 2026-12-08): raw video is saved only around a flag; with no trigger nothing raw is written. Pre-event footage lives only in a short in-memory ring buffer that is discarded unless a flag fires.
- Cloud reasoning (decided 2026-12-08, conditional): the owner approved sending only privacy-filtered event data (pose keypoints, object boxes, tight object crops with person pixels erased, at most a heavily blurred room) to a cloud model, triggered by an event, IF it is legally allowed in their jurisdiction. Owner is in Michigan. General reading (not legal advice): privacy-filtered cloud processing for testing at the owner's own home, with the camera on their own door/porch, raises no Michigan-specific bar; do not record audio (MCL 750.539c eavesdropping). Selling to others needs a lawyer and per-state review (e.g. Illinois BIPA for Illinois customers). Raw frames never go to the cloud. Cloud output remains "possible activity, for review", never verification.
- Product goal: alert on break-in escalation before entry/ignition (loitering at door -> prying the lock with a tool -> kicking -> breaking glass -> pouring liquid/ignition), modelled on a real arson attack the owner described. Alert severity should rise with the stage reached. Owner decision (2026-12-08): when stages 0, 1 and 2 all occur, text the owner a "Call 911" message with a ready-to-read call script (address, cross street, stage times, local police number for when they are away). The app still never contacts 911 itself, and the script says "possible", never confirmed. Custom wording needs Twilio standard mode; trial presets cannot carry it.
- Two-stage AI check (owner decision 2026-12-08): on a flag, a local vision model on the Mac checks frames first, then a stronger cloud vision model gives a second opinion. Frames sent to the cloud have faces masked (head box from pose face points, or estimated from shoulders; if the head can't be located, the frame is not sent) but keep hands, carried objects and body movement visible. Sent only around flags, never continuously. Use a paid tier that does not train on inputs. Timing: the first SMS goes out immediately on the existing trigger and never waits for a model; model results arrive as a follow-up SMS that can raise severity but never cancel an alert; each model call has a hard timeout. The local encrypted break-glass copy stays unmasked. Owner chose Gemini for the cloud check (2026-12-08), keeping a provider swap possible; the local-model stage is not built yet.
- Pose movement is not proof of forced entry, a weapon, an accelerant, damage, identity, or intent. Experimental signals must be labeled as possible activity until validated on the actual camera setup.

**Why:** The owner prioritized accurate security monitoring and limited video exposure, but explicitly replaced manual SMS approval after testing and receiving no text.

**How to apply:** Preserve these constraints when adding detectors, notification workflows, storage, or new camera hardware to AI Guard.

Automatic SMS must distinguish provider queue acceptance from confirmed delivery, and preserve duplicate protection when a provider response is ambiguous.

**Why:** A timeout can occur after the provider accepts a message. Blind retries or a new incident ID can send duplicates and incur extra charges.

**How to apply:** Treat ambiguous outcomes as unknown, retain the incident idempotency key and repeat limit, and never label a queued message as delivered. Before scaling to multiple server instances, replace local-only safety storage with a shared transactional store.

Twilio SMS sending uses its direct server-side API, not the connected Twilio connector.

**Why:** The connector's current documented transport cannot send Twilio's required form-encoded message body. Merely connecting it does not enable SMS sending.

**How to apply:** Keep credentials on the server and use form-encoded message creation without automatic POST retries. Do not assume Twilio supports OneSignal's provider-side idempotency contract.
