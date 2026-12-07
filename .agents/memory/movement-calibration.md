---
name: Movement calibration reference
description: Why timestamp-normalized movement retains the offline reference threshold rather than the former live behavior.
---

Use the old offline 15 fps behavior as the reference when choosing the timestamp-normalized movement threshold and score scale, not the old animation-cadence-dependent live behavior.

**Why:** There was no single previous live threshold in time units: identical movement changed with frame rate. Preserving the offline reference gives a reproducible baseline without claiming that it is calibrated for the entryway camera.

**How to apply:** Treat future threshold tuning as a versioned detector change. Synthetic cadence agreement does not establish real-camera alarm accuracy; retain the offline/live limitations and require staged-camera evidence before making accuracy claims.
