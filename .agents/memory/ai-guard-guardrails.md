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
- Pose movement is not proof of forced entry, a weapon, an accelerant, damage, identity, or intent. Experimental signals must be labeled as possible activity until validated on the actual camera setup.

**Why:** The owner prioritized accurate security monitoring and limited video exposure, but explicitly replaced manual SMS approval after testing and receiving no text.

**How to apply:** Preserve these constraints when adding detectors, notification workflows, storage, or new camera hardware to AI Guard.

Automatic SMS must distinguish provider queue acceptance from confirmed delivery, and preserve duplicate protection when a provider response is ambiguous.

**Why:** A timeout can occur after the provider accepts a message. Blind retries or a new incident ID can send duplicates and incur extra charges.

**How to apply:** Treat ambiguous outcomes as unknown, retain the incident idempotency key and repeat limit, and never label a queued message as delivered. Before scaling to multiple server instances, replace local-only safety storage with a shared transactional store.

Twilio SMS sending uses its direct server-side API, not the connected Twilio connector.

**Why:** The connector's current documented transport cannot send Twilio's required form-encoded message body. Merely connecting it does not enable SMS sending.

**How to apply:** Keep credentials on the server and use form-encoded message creation without automatic POST retries. Do not assume Twilio supports OneSignal's provider-side idempotency contract.
