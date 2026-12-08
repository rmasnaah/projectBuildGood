import { test } from "node:test";
import assert from "node:assert/strict";
import { fillSilhouette, PERSON_MASK_THRESHOLD } from "./composite";

test("silhouette is opaque above the threshold and transparent below it", () => {
  const confidence = new Float32Array([0, PERSON_MASK_THRESHOLD - 0.05, PERSON_MASK_THRESHOLD + 0.05, 1]);
  const out = new Uint8ClampedArray(confidence.length * 4);
  fillSilhouette(confidence, out);
  assert.deepEqual([out[3], out[7], out[11], out[15]], [0, 0, 255, 255]);
});

test("silhouette pixels carry a solid colour, never source pixels", () => {
  const out = new Uint8ClampedArray(8).fill(123);
  fillSilhouette(new Float32Array([0.9, 0.9]), out);
  assert.deepEqual([...out.slice(0, 3)], [...out.slice(4, 7)]);
  assert.notEqual(out[0], 123);
});
