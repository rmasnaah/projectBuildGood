# Movement detector v2

This is an experimental movement cue, not an action classifier, threat probability,
or evidence of identity, forced entry, objects, damage, or intent.

## Shared rule

- Select shoulders, elbows, wrists, and hips (eight points).
- Average their Euclidean displacement in normalized image x/y coordinates and
  divide by elapsed media time in seconds. Flag speed **strictly greater than
  1.05 image-coordinate units per second**.
- The threshold equals the former 0.07 displacement threshold at 15 fps. This
  retains the offline reference behavior; it is intentionally a detector change
  for other frame rates, not evidence that the threshold is accurate.
- Keep the movement cue score on the old 15 fps reference scale:
  `min(0.97, speed * 5.2 / 15)`. It is not a probability or physical speed.
- First valid pose establishes a baseline. Duplicate timestamps do nothing.
  Missing/invalid joints, failed inference, and non-finite timestamps break the
  comparison; the next valid pose establishes a fresh baseline.
- Gaps **greater than 250 ms** also establish a fresh baseline, avoiding comparisons
  across stalls. This supports continuous inputs down to 4 fps, but does not claim
  to capture motion between samples. Frequent longer gaps can prevent flags.
- Candidates have a **strictly greater than 90 second** media-time cooldown, starting
  with the first candidate. Tracking loss and long gaps do not clear it. Each
  new session/clip or backwards media timeline resets the detector and cooldown.

Both live monitoring and file analysis use the same stateful detector. Live
monitoring uses presented-video-frame media timestamps when the browser supports
`requestVideoFrameCallback`; older browsers use approximate video playback time
from animation callbacks, ignoring duplicate timestamps. Offline evaluation
samples the local file at requested 15 fps media times; decoder frame selection
can differ from those requested times.

## Versioning and historical results

New live candidates record the detector rule identifier. New offline results
record the rule plus their 15 fps sampling mode. Existing event history is not
rewritten or relabeled. Historical evaluation runs keep their original rule,
candidate times, and export data, but are marked outdated and count as unknown
instead of contributing to current-rule success, failure, delay, or normal-hour
metrics. Reattach and rerun files to evaluate with the current rule.

## What the tests establish

`npm test` includes deterministic synthetic stationary, linear, diagonal, and
piecewise trajectories at 5, 10, 15, 24, 30, 60, and 120 fps. It checks speed/score
agreement, flag decisions, onset timing within one sample, cooldown, jittered
intervals, frame drops, duplicates, invalid/missing poses, long gaps, timeline
resets, and historical-result exclusion.

These tests establish math and state behavior, **not real-camera accuracy**.
Threshold-crossing counts remain sample counts, not cadence-independent event
counts. Brief or reversing movements can disappear between samples; pose noise
can produce larger speed estimates at short intervals. Camera framing, body size,
lighting, visibility, CPU/GPU pose estimates, browser decoding, approximate
fallback timestamps, and dropped frames can all change outcomes. The offline
coverage check remains diagnostic only and does not gate live flags.

All frame and pose analysis stays local. Live candidates remain pending human
review. Only owner approval saves a clip; sending SMS still requires a separate,
explicit confirmation. Offline evaluation never creates live events, saves video,
or sends messages.
