---
name: AI Guard privacy and alert guardrails
description: Product constraints for local camera processing, event review, and security notifications.
---

- The initial target is one MacBook camera facing an entryway, with a responsive web dashboard.
- The owner confirmed that the intended camera framing includes the full body and doorway.
- Camera frames and pose processing should remain on the local device. Stick-figure display reduces exposure but is not guaranteed anonymization.
- Save an event clip only after the owner approves that event. Keep unapproved clips temporary and local.
- The owner now requires an automatic SMS after two flagged actions, with no per-alert approval. The definition and time window for two distinct actions must be agreed before implementation. Do not automatically contact emergency services.
- Pose movement is not proof of forced entry, a weapon, an accelerant, damage, identity, or intent. Experimental signals must be labeled as possible activity until validated on the actual camera setup.

**Why:** The owner prioritized accurate security monitoring and limited video exposure, but explicitly replaced manual SMS approval after testing and receiving no text.

**How to apply:** Preserve these constraints when adding detectors, notification workflows, storage, or new camera hardware to AI Guard.
