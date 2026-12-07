import assert from "node:assert/strict";
import test from "node:test";
import { createBurstTracker } from "./policy";

function tracker() {
  let counter = 0;
  return createBurstTracker(() => `burst-${++counter}`);
}
function quiet(t: ReturnType<typeof tracker>, from: number, to: number) {
  for (let ms = from; ms <= to; ms += 100) t.update(0.2, ms);
}
test("adjacent high-speed frames and continuous motion count as one burst", () => {
  const t = tracker();
  assert.equal(t.update(2, 100)?.burst.ordinal, 1);
  for (let ms = 200; ms < 30_000; ms += 100) assert.equal(t.update(2, ms), null);
});
test("two distinct bursts within 30 seconds complete exactly one pair", () => {
  const t = tracker();
  const first = t.update(2, 100)!.burst;
  quiet(t, 200, 1200);
  const second = t.update(2, 1300)!;
  assert.equal(second.burst.ordinal, 2);
  assert.deepEqual(second.pair?.map((b) => b.id), [first.id, second.burst.id]);
  assert.equal(t.update(2, 1400), null);
});
test("a two-second movement followed by one second of quiet and the same movement completes a pair", () => {
  const t = tracker();
  const first = t.update(2, 100)!.burst;
  for (let ms = 200; ms <= 2000; ms += 100) assert.equal(t.update(2, ms), null);
  quiet(t, 2100, 3000);
  const repeatedMovement = t.update(2, 3100)!;
  assert.equal(repeatedMovement.burst.ordinal, 2);
  assert.deepEqual(repeatedMovement.pair?.map((b) => b.id), [first.id, repeatedMovement.burst.id]);
});
test("brief dip below threshold cannot rearm", () => {
  const t = tracker();
  t.update(2, 100);
  quiet(t, 200, 1000);
  assert.equal(t.update(2, 1100), null);
});
test("one second of observed quiet is required, not missing or stalled frames", () => {
  const t = tracker();
  t.update(2, 100);
  t.update(0.2, 200);
  t.update(null, 300);
  t.update(0.2, 1400);
  assert.equal(t.update(2, 1500), null);
  quiet(t, 1600, 2600);
  assert.equal(t.update(2, 2700)?.burst.ordinal, 2);
});
test("a stale first burst expires and the next burst starts a fresh pair", () => {
  const t = tracker();
  t.update(2, 100);
  quiet(t, 200, 31_000);
  assert.equal(t.tick(31_001), null);
  assert.equal(t.update(2, 31_100)?.burst.ordinal, 1);
});
test("the exact 30-second boundary is included", () => {
  const t = tracker();
  t.update(2, 100);
  quiet(t, 200, 30_000);
  assert.ok(t.update(2, 30_100)?.pair);
});
test("duplicate and backwards times cannot manufacture a pair", () => {
  const t = tracker();
  t.update(2, 100);
  assert.equal(t.update(2, 100), null);
  assert.equal(t.update(2, 90), null);
  assert.equal(t.update(2, 200), null);
});
test("null tracking followed by high speed never counts as separate quiet", () => {
  const t = tracker();
  t.update(2, 100);
  t.update(null, 200);
  assert.equal(t.update(2, 300), null);
  assert.equal(t.update(NaN, 400), null);
  assert.equal(t.update(2, 500), null);
});
