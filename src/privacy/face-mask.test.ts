import { test } from "node:test";
import assert from "node:assert/strict";
import { headBox, headBoxes, type PosePoint } from "./face-mask";

const hidden: PosePoint = { x: 0, y: 0, visibility: 0 };
function pose(points: Record<number, PosePoint>): PosePoint[] {
  return Array.from({ length: 33 }, (_, i) => points[i] ?? hidden);
}
const shoulders = { 11: { x: 0.6, y: 0.5, visibility: 1 }, 12: { x: 0.4, y: 0.5, visibility: 1 } };
const face = { 0: { x: 0.5, y: 0.3, visibility: 1 }, 7: { x: 0.47, y: 0.29, visibility: 1 }, 8: { x: 0.53, y: 0.29, visibility: 1 } };
const inside = (b: { x: number; y: number; w: number; h: number }, x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

test("visible face points produce a box covering every face point", () => {
  const box = headBox(pose({ ...face, ...shoulders }), 1000, 1000)!;
  for (const p of Object.values(face)) assert.ok(inside(box, p.x * 1000, p.y * 1000));
});

test("the box does not reach down to the hands", () => {
  const box = headBox(pose({ ...face, ...shoulders }), 1000, 1000)!;
  assert.ok(box.y + box.h < 0.5 * 1000, "box stays above the shoulders");
});

test("with the face hidden, the head is estimated above the shoulders", () => {
  const box = headBox(pose(shoulders), 1000, 1000)!;
  assert.ok(inside(box, 500, 350), "covers where the head would be");
  assert.ok(box.y + box.h <= 500);
});

test("no face and no shoulders: the head cannot be located", () => {
  assert.equal(headBox(pose({ 15: { x: 0.5, y: 0.7, visibility: 1 } }), 1000, 1000), null);
});

test("one unlocatable person blocks the whole frame", () => {
  assert.equal(headBoxes([pose({ ...face, ...shoulders }), pose({})], 1000, 1000), null);
  assert.equal(headBoxes([], 1000, 1000), null);
  assert.equal(headBoxes([pose({ ...face, ...shoulders })], 1000, 1000)?.length, 1);
});
