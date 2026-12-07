import assert from "node:assert/strict";
import test from "node:test";
import {
  canFlag, createMovementDetector, jointPositions, MAX_SAMPLE_GAP_MS,
  MOVEMENT_RULE, MOVEMENT_THRESHOLD, movementScore,
} from "./movement";
import { EVALUATION_RULE } from "./results";

const pose = (x: number, y = 0) => Array.from({ length: 8 }, () => [x, y]);
const rates = [5, 10, 15, 24, 30, 60, 120];

test("constant synthetic trajectories have equal speed, score, and flag decisions at 5–120 fps", () => {
  for (const speed of [0, 0.3, 1, 1.1, 2]) {
    for (const fps of rates) {
      const detector = createMovementDetector();
      const candidates: number[] = [];
      // Diagonal motion also verifies Euclidean averaging, not just x changes.
      for (let i = 0; i <= fps * 2; i++) {
        const time = i / fps;
        const reading = detector.update(pose(speed * 0.6 * time, speed * 0.8 * time), time * 1000);
        if (!i) { assert.equal(reading, null); continue; }
        assert.ok(reading);
        assert.ok(Math.abs(reading.speed - speed) < 1e-10, `${speed} at ${fps} fps`);
        assert.ok(Math.abs(reading.score - movementScore(speed)) < 1e-10);
        assert.equal(reading.crossed, speed > MOVEMENT_THRESHOLD);
        if (reading.candidate) candidates.push(time);
      }
      assert.equal(candidates.length, speed > MOVEMENT_THRESHOLD ? 1 : 0);
      if (candidates.length) assert.equal(candidates[0], 1 / fps);
    }
  }
});

test("piecewise stationary/moving trajectories flag within one sample of onset across rates", () => {
  for (const fps of rates) {
    const detector = createMovementDetector();
    const candidates: number[] = [];
    for (let i = 0; i <= fps * 3; i++) {
      const time = i / fps;
      const x = Math.max(0, Math.min(time - 1, 1)) * 2;
      const reading = detector.update(pose(x), time * 1000);
      if (reading?.candidate) candidates.push(time);
    }
    assert.equal(candidates.length, 1);
    assert.ok(candidates[0] > 1 && candidates[0] <= 1 + 1 / fps + 1e-10);
  }
});

test("irregular and dropped frames normalize using actual elapsed time", () => {
  const detector = createMovementDetector();
  for (const time of [0, 17, 49, 115, 215, 415, 450, 690]) {
    const reading = detector.update(pose(1.2 * time / 1000), time);
    if (!time) assert.equal(reading, null);
    else {
      assert.ok(reading);
      assert.ok(Math.abs(reading.speed - 1.2) < 1e-10);
      assert.equal(reading.crossed, true);
      assert.equal(reading.candidate, time === 17);
    }
  }
});

test("duplicate media frames cannot replace the baseline or create candidates", () => {
  const detector = createMovementDetector();
  detector.update(pose(0), 0);
  assert.equal(detector.update(pose(99), 0), null);
  const reading = detector.update(pose(0.12), 100)!;
  assert.ok(Math.abs(reading.speed - 1.2) < 1e-10);
  assert.equal(reading.candidate, true);
  assert.equal(detector.update(pose(99), 100), null);
});

test("tracking loss, invalid joints, and non-finite times break comparisons without clearing cooldown", () => {
  for (const invalid of [null, [], pose(NaN), pose(Infinity), [[0, 0]]]) {
    const detector = createMovementDetector();
    detector.update(pose(0), 0);
    assert.equal(detector.update(pose(0.2), 100)?.candidate, true);
    assert.equal(detector.update(invalid, 200), null);
    assert.equal(detector.update(pose(1), 300), null);
    assert.equal(detector.update(pose(1.2), 400)?.candidate, false);
  }
  for (const time of [NaN, Infinity, -Infinity]) {
    const detector = createMovementDetector();
    detector.update(pose(0), 0);
    assert.equal(detector.update(pose(1), time), null);
    assert.equal(detector.update(pose(2), 100), null);
  }
});

test("long gaps reset speed baseline, not cooldown; the gap boundary remains usable", () => {
  const detector = createMovementDetector();
  detector.update(pose(0), 0);
  assert.equal(detector.update(pose(0.5), MAX_SAMPLE_GAP_MS)?.candidate, true);
  assert.equal(detector.update(pose(10), 501), null);
  assert.equal(detector.update(pose(10.2), 601)?.candidate, false);
});

test("backwards media time starts a new timeline, and independent sessions start fresh", () => {
  const detector = createMovementDetector();
  detector.update(pose(0), 1000);
  assert.equal(detector.update(pose(0.2), 1100)?.candidate, true);
  assert.equal(detector.update(pose(0), 0), null);
  assert.equal(detector.update(pose(0.2), 100)?.candidate, true);
  const next = createMovementDetector();
  assert.equal(next.update(pose(0), 0), null);
  assert.equal(next.update(pose(0.2), 100)?.candidate, true);
});

test("shared cooldown remains strictly greater than 90 seconds at every frame rate", () => {
  for (const fps of rates) {
    const detector = createMovementDetector();
    const candidates: number[] = [];
    for (let i = 0; i <= fps * 91; i++) {
      const reading = detector.update(pose(i / fps * 2), i * 1000 / fps);
      if (reading?.candidate) candidates.push(i * 1000 / fps);
    }
    assert.equal(candidates.length, 2);
    assert.ok(candidates[1] - candidates[0] > 90_000);
    assert.ok(candidates[1] - candidates[0] <= 90_000 + 1000 / fps + 1e-8);
  }
  assert.equal(canFlag(MOVEMENT_THRESHOLD, 100_000, 0), false);
  assert.equal(canFlag(2, 90_000, 0), false);
  assert.equal(canFlag(2, 90_001, 0), true);
  for (const speed of [NaN, Infinity, -Infinity]) assert.equal(canFlag(speed, 100_000, 0), false);
});

test("baseline snapshots cannot be changed by callers and all eight joints contribute equally", () => {
  const detector = createMovementDetector();
  const initial = pose(0);
  detector.update(initial, 0);
  initial[0][0] = 100;
  const current = pose(0);
  current[0][0] = 0.8;
  assert.equal(detector.update(current, 100)?.speed, 1);
  const invalid = Array.from({ length: 33 }, () => ({ x: 0, y: 0 }));
  invalid[11].x = NaN;
  assert.equal(jointPositions(invalid), null);
});

test("v2 version and score retain explicit reference to the new speed semantics", () => {
  assert.match(MOVEMENT_RULE, /speed.*v2$/);
  assert.equal(EVALUATION_RULE, `${MOVEMENT_RULE}-sampled15fps`);
  assert.ok(Math.abs(movementScore(1.05) - 0.07 * 5.2) < 1e-10);
});
