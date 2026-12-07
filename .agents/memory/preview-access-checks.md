---
name: Preview access checks
description: Why local screenshots and workflow readiness are insufficient to confirm the owner can open this app.
---

Verify the public development URL before sharing it; local screenshots alone are not evidence of working external access.

**Why:** Vite's live-reload WebSocket listener can be assigned the default public route while the application remains healthy locally. The owner then sees HTTP 426 “Upgrade Required” instead of the app.

**How to apply:** When the public URL returns 426, compare routing for the application listener and the live-reload listener before changing application code. Confirm the public page and a public API request both work after correcting routing.

Do not rely on changing the public mapping alone while leaving a competing WebSocket listener running.

**Why:** The mapping reverted after the first correction. Sharing the application's HTTP listener removes the competing service rather than only correcting its current route.

**How to apply:** Preserve a single application listener for HTTP and development WebSockets. Let the client derive its WebSocket port from the page rather than forcing the public TLS port, so both local screenshot checks and proxied browser access work.
