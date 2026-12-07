import assert from "node:assert/strict";
import test from "node:test";
import { averageDisplacement, canFlag, jointPositions, movementScore } from "./movement";
import { actionDelay, EVALUATION_RULE, outcome, summarize, validateWindow, type TestClip } from "./results";

const fixture = (patch: Partial<TestClip> = {}): TestClip => ({
  id: "sample", name: "sample.webm", size: 100, lastModified: 0,
  expected: "gesture", split: "held-out", notes: "", onset: 2, end: 6, duration: 10,
  result: {
    rule: EVALUATION_RULE, analyzedAt: "2026-12-07T00:00:00.000Z",
    duration: 10, samples: 150, trackedSamples: 150, coverage: 1,
    candidateTimes: [3], thresholdCrossings: 5,
  },
  ...patch,
});

test("rule selects eight upper body/hip points, not ankles or knees", () => {
  const landmarks = Array.from({ length: 33 }, (_, i) => ({ x: i, y: -i }));
  assert.deepEqual(jointPositions(landmarks)?.map(([x]) => x), [11, 12, 13, 14, 15, 16, 23, 24]);
  assert.equal(jointPositions([]), null);
});
test("displacement averages normalized Euclidean changes and preserves score", () => {
  const previous = Array.from({ length: 8 }, () => [0, 0]);
  const current = Array.from({ length: 8 }, () => [0.06, 0.08]);
  assert.ok(Math.abs(averageDisplacement(current, previous) - 0.1) < 1e-10);
  assert.equal(movementScore(15), 0.97);
  assert.equal(movementScore(0), 0);
});
test("strict threshold and strict 90 second cooldown are preserved", () => {
  assert.equal(canFlag(1.05, 100_000, 0), false);
  assert.equal(canFlag(1.051, 90_000, 0), false);
  assert.equal(canFlag(1.051, 90_001, 0), true);
  assert.equal(canFlag(1.051, 100, -Infinity), true);
});
test("gesture counts only candidates inside annotated interval", () => {
  const clip = fixture();
  assert.equal(outcome(clip), "flagged-gesture");
  assert.equal(actionDelay(clip), 1);
  clip.result!.candidateTimes = [1, 7];
  assert.equal(outcome(clip), "missed-gesture");
  assert.equal(actionDelay(clip), null);
});
test("normal flags and no-flags have distinct outcomes", () => {
  const clip = fixture({ expected: "normal" });
  assert.equal(outcome(clip), "false-flag");
  clip.result!.candidateTimes = [];
  assert.equal(outcome(clip), "no-flag");
});
test("insufficient visibility never counts as a correct no-flag", () => {
  const clip = fixture({ expected: "normal" });
  clip.result!.coverage = 0.79;
  clip.result!.candidateTimes = [];
  assert.equal(outcome(clip), "unknown");
  clip.result!.coverage = 0.8;
  assert.equal(outcome(clip), "no-flag");
});
test("unknown, unlabeled and not-run remain separate", () => {
  assert.equal(outcome(fixture({ expected: "unknown" })), "unknown");
  assert.equal(outcome(fixture({ expected: "unlabeled" })), "unlabeled");
  assert.equal(outcome(fixture({ result: undefined })), "not-run");
});
test("invalid gesture intervals are unknown rather than success or miss", () => {
  for (const patch of [{ onset: -1 }, { end: 11 }, { onset: 6 }, { onset: NaN }, { end: Infinity }]) {
    const clip = fixture(patch);
    assert.ok(validateWindow(clip));
    assert.equal(outcome(clip), "unknown");
  }
});
test("summaries separate held-out from tuning and exclude unknown hours", () => {
  const normal = fixture({ expected: "normal" });
  const poorTracking = fixture({ expected: "normal", id: "bad" });
  poorTracking.result!.coverage = 0.1;
  const summary = summarize([normal, poorTracking, fixture({ split: "tuning" })], "held-out");
  assert.equal(summary.total, 2);
  assert.equal(summary.falseFlagClips, 1);
  assert.equal(summary.unknown, 1);
  assert.equal(summary.normalSeconds, 10);
  assert.equal(summary.falseCandidatesPerHour, 360);
});
test("empty denominators are unavailable, never fabricated zero rates", () => {
  assert.equal(summarize([], "held-out").falseCandidatesPerHour, null);
});
test("historical and unversioned results stay available but cannot contaminate current metrics", () => {
  for (const rule of ["pose-displacement-0.07-cooldown90s-sampled15fps-v1", "", "future-rule"]) {
    const clip = fixture({ expected: "normal" });
    clip.result!.rule = rule;
    assert.equal(outcome(clip), "unknown");
    const summary = summarize([clip, fixture({ expected: "normal" })], "held-out");
    assert.equal(summary.unknown, 1);
    assert.equal(summary.normalSeconds, 10);
    assert.equal(summary.falseFlagClips, 1);
    assert.deepEqual(clip.result!.candidateTimes, [3]);
    clip.expected = "gesture";
    assert.equal(actionDelay(clip), null);
  }
});
