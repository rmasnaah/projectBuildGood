---
name: Synthetic video test limits
description: Why workflow fixtures must not pin pose detections or imply accuracy.
---

Synthetic color patterns are decode/workflow fixtures, not pose ground truth.
Do not require a fixed pose count, candidate count, or classification from them.

**Why:** Real MediaPipe inference produced visible landmarks and a movement
candidate on a generated pattern containing no people. Encoding/backend/model
differences can change those outputs; asserting them would turn workflow tests
into unsupported detector-accuracy claims.

**How to apply:** Run the real decoder and inference for browser workflow checks,
assert valid diagnostics and storage/cancellation behavior, and use controlled
landmarks in unit tests for exact rule math. Require staged-camera evidence for
real-world accuracy claims.
