# Repeatable local video evaluation checks

Run from the project root:

```sh
npm ci
npx playwright install chromium   # only if Chromium is not already installed
npm run test:e2e
```

The suite uses `/repl/tools/bin/chromium` when available, otherwise Playwright's
installed Chromium. It type-checks its own code before running. It reuses the
development server at port 5000 or starts `npm run dev` and stops that server when
finished. The app's normal secret configuration is required by that server;
tests never read secret values, submit a PIN, or alter server authentication.
Do not run against a production deployment.

## What runs

`tests/fixtures/synthetic-pattern.webm` is a committed 54 KB, 12-second,
160 × 120, 15 fps, seekable VP9 WebM. It contains only a generated color pattern,
no people, audio, camera footage, or personal data. The optional regeneration
command is `bash tests/fixtures/generate-video.sh` (requires FFmpeg with libvpx).
FFmpeg versions can change the encoded bytes; tests use the committed bytes,
not a hardcoded byte count. The browser creates a real `File` with a fixed
modified date so reattachment checks are repeatable.

The tests exercise the actual page, hook, video decoder, MediaPipe WASM/model,
and browser storage. **Analysis, model inference, and results are not mocked.**
Internet access is needed for the exact, versioned public model and WASM downloads
used by the app. Missing downloads fail the run; tests do not skip inference or
substitute fabricated results.

The six checks cover:

- Consent gating; local preview decoding; a complete run; labels, split, notes,
  gesture interval, and result surviving reload; files detaching after reload;
  repeated exact metadata reattachment preserving the same row, ID, and result.
- A change to **each** of name, size, or modified date creating a separate entry
  rather than attaching to the original.
- Cancellation after actual sampling starts saving no partial result; a later
  successful run; cancellation of a rerun preserving that completed result.
- Leaving the page during sampling aborting the run and discarding attachment.
- Corrupt video displaying a decode error without saving a result.
- An untouched browser context remaining locked, and real server auth status,
  SMS endpoints, and logout still rejecting unauthenticated access.

The download is parsed and checked against saved metadata, with an exact clip
field list and no video bytes, file objects, frames, or blob URLs. No approved
clip database or live event is created by the evaluation flow.

## Authentication and side-effect isolation

Each test gets a fresh browser context. `tests/browser/fixtures.ts` intercepts
that context's `GET /api/auth/status`, returning a UI-only signed-in status.
The app shell's `GET /api/sms/setup` and `GET /api/sms/auto/status` readiness
checks are also answered locally as unconfigured and disarmed, with no recipient
data. No provider lookup is made and no SMS control is activated.
No server session cookie is created. No application route, environment flag,
shared auth state, or deployed auth code is changed. A separate unmocked context
and API request context verify the real access boundary.

Browser requests are denied and recorded unless they are app assets or the exact
public, read-only model/WASM URLs. Google Fonts CSS is answered locally with an
empty stylesheet to remove an unrelated network dependency. Any other request
fails the test, including SMS sends, setup changes, arming, triggers, uploads,
or analytics attempts.
The explicit real-server SMS authorization probes submit empty bodies without
cookies and must return 401; they never reach the connector.

Traces, failure screenshots, and HTML reports stay in ignored
`generated-artifacts/`; no test recordings or generated reports ship with the app.

## Limits

This verifies the evaluation workflow, **not detector accuracy**, human behavior,
entryway calibration, or live-camera alarm reliability. Even a color pattern can
produce spurious inferred poses. Tests check valid diagnostic ranges and
consistent persistence, not a fixed number of poses, candidates, or a claimed
correct classification. Matching uses name/size/date, not a content hash; an
identically sized replacement with the same metadata is intentionally not
distinguished by these tests.

The current suite targets Chromium and WebM. It does not establish Safari/iOS
or Firefox compatibility, H.264/MOV decoding, or reliable storage under quota,
private-browsing, or corrupt-history conditions.
