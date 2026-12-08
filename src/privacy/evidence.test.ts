import { test } from "node:test";
import assert from "node:assert/strict";
import { createEvidenceBuffer, isRawExpired, RAW_RETENTION_MS } from "./evidence-buffer";
import { createVault, importLockKey, openSegment, sealSegment, unlockVault } from "./evidence-crypto";

const seg = (startedAt: number, endedAt = startedAt + 10_000) => ({ startedAt, endedAt, data: `s${startedAt}` });
let ids = 0;
const newId = () => `incident-${++ids}`;

test("with no flag, no raw segment is ever released for storage", () => {
  const buffer = createEvidenceBuffer<string>();
  for (let t = 0; t < 600_000; t += 10_000) assert.equal(buffer.addSegment(seg(t), t + 10_000), null);
});

test("a flag releases only the pre-event window, then keeps segments until the post window closes", () => {
  const buffer = createEvidenceBuffer<string>({ preEventMs: 30_000, postEventMs: 20_000 });
  for (let t = 0; t < 100_000; t += 10_000) buffer.addSegment(seg(t), t + 10_000);
  const order = buffer.flag(100_000, newId);
  assert.deepEqual(order.segments.map((s) => s.data), ["s70000", "s80000", "s90000"]);
  assert.equal(buffer.addSegment(seg(100_000), 110_000)?.incidentId, order.incidentId);
  assert.ok(buffer.addSegment(seg(110_000), 120_000));
  assert.ok(buffer.addSegment(seg(120_000), 130_000), "segment starting at the window edge is kept");
  assert.equal(buffer.addSegment(seg(130_000), 140_000), null, "after the window nothing is kept");
  assert.equal(buffer.incidentId, null);
});

test("a second flag inside the window extends the same incident without re-releasing segments", () => {
  const buffer = createEvidenceBuffer<string>({ preEventMs: 30_000, postEventMs: 20_000 });
  buffer.addSegment(seg(0), 10_000);
  const first = buffer.flag(10_000, newId);
  const second = buffer.flag(25_000, newId);
  assert.equal(second.incidentId, first.incidentId);
  assert.deepEqual(second.segments, []);
  assert.ok(buffer.addSegment(seg(40_000), 50_000), "window now runs to 45s");
});

test("clear drops the in-memory ring", () => {
  const buffer = createEvidenceBuffer<string>();
  buffer.addSegment(seg(0), 10_000);
  buffer.clear();
  assert.deepEqual(buffer.flag(10_000, newId).segments, []);
});

test("raw evidence expires after 24 hours", () => {
  assert.equal(isRawExpired(0, RAW_RETENTION_MS - 1), false);
  assert.equal(isRawExpired(0, RAW_RETENTION_MS), true);
});

test("segments sealed with the public key open only with the owner's passphrase", async () => {
  const vault = await createVault("correct horse battery", 1000);
  const data = new TextEncoder().encode("raw frame bytes").buffer;
  const sealed = await sealSegment(await importLockKey(vault), data);
  assert.notDeepEqual(new Uint8Array(sealed.ciphertext), new Uint8Array(data));
  await assert.rejects(unlockVault(vault, "wrong passphrase!!"), /Wrong passphrase/);
  const opened = await openSegment(await unlockVault(vault, "correct horse battery"), sealed);
  assert.equal(new TextDecoder().decode(opened), "raw frame bytes");
});

test("short passphrases are refused", async () => {
  await assert.rejects(createVault("short"), /at least 12/);
});
