---
name: Preview access checks
description: Why local screenshots and workflow readiness are insufficient to confirm the owner can open this app.
---

Verify the public development URL before sharing it; local screenshots alone are not evidence of working external access.

**Why:** Vite's live-reload WebSocket listener can be assigned the default public route while the application remains healthy locally. The owner then sees HTTP 426 “Upgrade Required” instead of the app.

**How to apply:** When the public URL returns 426, compare routing for the application listener and the live-reload listener before changing application code. Confirm the public page and a public API request both work after correcting routing.
