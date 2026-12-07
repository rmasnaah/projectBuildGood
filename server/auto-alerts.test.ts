import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAutoAlertService, validatePair } from "./auto-alerts";
import { AUTO_ALERT_MESSAGE, SMS_REPEAT_MS, createBurstTracker, type BurstPair } from "../src/alerts/policy";

const APP = "00000000-0000-4000-8000-000000000000";
const pair = (time: number): BurstPair => [
  { id: randomUUID(), occurredAt: time - 2000, speed: 2, ordinal: 1 },
  { id: randomUUID(), occurredAt: time, speed: 2, ordinal: 2 },
];
async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ai-guard-alert-test-"));
  return { file: path.join(dir, "ledger.json"), cleanup: () => rm(dir, { recursive: true, force: true }) };
}
test("pair validation rejects stale, duplicate, future, and too-close bursts", () => {
  const now = 1_000_000;
  assert.ok(validatePair(pair(now), now));
  for (const change of [
    (p: BurstPair) => { p[1].id = p[0].id; },
    (p: BurstPair) => { p[1].occurredAt = p[0].occurredAt + 50; },
    (p: BurstPair) => { p[0].occurredAt = now - 30_001; },
    (p: BurstPair) => { p[1].speed = 1.05; },
    (p: BurstPair) => { p[1].occurredAt = now + 30_000; },
  ]) {
    const bursts = pair(now); change(bursts); assert.equal(validatePair(bursts, now), false);
  }
  assert.equal(validatePair(pair(now - 70_000), now), false);
  assert.equal(validatePair([], now), false);
});
test("automatic send uses the fixed approved message, alias, and incident idempotency key", async () => {
  const f = await fixture();
  try {
    const id = randomUUID();
    const service = createAutoAlertService(f.file, async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(url, "/notifications");
      assert.equal(body.contents.en, AUTO_ALERT_MESSAGE);
      assert.equal(body.target_channel, "sms");
      assert.equal(body.idempotency_key, id);
      assert.deepEqual(body.include_aliases, { external_id: ["owner"] });
      return { response: { ok: true, status: 200 }, body: { id: "provider-message" } };
    }, () => 100_000);
    const receipt = await service.trigger(APP, "owner", id, pair(100_000));
    assert.equal(receipt.status, "queued");
    assert.equal(receipt.messageId, "provider-message");
    assert.equal(receipt.nextAllowedAt, 100_000 + SMS_REPEAT_MS);
    assert.ok(receipt.burstTimes?.length === 2);
  } finally { await f.cleanup(); }
});
test("concurrent and repeated requests send once and survive service recreation", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const proxy = async () => { calls++; return { response: { ok: true, status: 200 }, body: { id: "message" } }; };
    const service = createAutoAlertService(f.file, proxy, () => 100_000);
    const id = randomUUID(), bursts = pair(100_000);
    await Promise.all([service.trigger(APP, "owner", id, bursts), service.trigger(APP, "owner", id, bursts)]);
    assert.equal(calls, 1);
    const restarted = createAutoAlertService(f.file, proxy, () => 100_500);
    assert.equal((await restarted.trigger(APP, "owner", id, bursts)).status, "queued");
    assert.equal((await restarted.trigger(APP, "owner", randomUUID(), pair(100_500))).status, "suppressed");
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }
});
test("a fresh pair can send after the five-minute limit, but a reused burst cannot", async () => {
  const f = await fixture();
  try {
    let now = 100_000, calls = 0;
    const service = createAutoAlertService(f.file, async () => { calls++; return { response: { ok: true, status: 200 }, body: { id: "message" } }; }, () => now);
    const bursts = pair(now);
    await service.trigger(APP, "owner", randomUUID(), bursts);
    now += SMS_REPEAT_MS;
    assert.equal((await service.trigger(APP, "owner", randomUUID(), bursts)).status, "suppressed");
    assert.equal((await service.trigger(APP, "owner", randomUUID(), pair(now))).status, "queued");
    assert.equal(calls, 2);
  } finally { await f.cleanup(); }
});
test("provider rejection and zero matched subscriptions never appear queued", async () => {
  const f = await fixture();
  try {
    for (const [status, ok] of [[400, false], [200, true]] as const) {
      const service = createAutoAlertService(`${f.file}-${status}`, async () => ({
        response: { ok, status }, body: {},
      }), () => 100_000);
      assert.equal((await service.trigger(APP, "owner", randomUUID(), pair(100_000))).status, "failed");
    }
  } finally { await f.cleanup(); }
});
test("ambiguous provider failures are unknown and do not allow immediate retries", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const service = createAutoAlertService(f.file, async () => { calls++; throw new Error("timeout"); }, () => 100_000);
    const receipt = await service.trigger(APP, "owner", randomUUID(), pair(100_000));
    assert.equal(receipt.status, "unknown");
    assert.equal((await service.trigger(APP, "owner", randomUUID(), pair(100_000))).status, "suppressed");
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }
});
test("corrupt safety storage fails closed without contacting the provider", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    await writeFile(f.file, "{broken");
    const service = createAutoAlertService(f.file, async () => { calls++; throw new Error(); });
    await assert.rejects(service.trigger(APP, "owner", randomUUID(), pair(Date.now())));
    assert.equal(calls, 0);
    assert.equal(await readFile(f.file, "utf8"), "{broken");
  } finally { await f.cleanup(); }
});
test("two live-style bursts trigger a request without any clip approval state", async () => {
  const f = await fixture();
  try {
    let now = 100_000, calls = 0;
    const service = createAutoAlertService(f.file, async () => {
      calls++;
      return { response: { ok: true, status: 200 }, body: { id: "queued-not-delivered" } };
    }, () => now);
    const tracker = createBurstTracker();
    tracker.update(2, now);
    for (let delta = 100; delta <= 1100; delta += 100) tracker.update(0.1, now + delta);
    now += 1200;
    const result = tracker.update(2, now)!;
    assert.ok(result.pair);
    assert.ok(validatePair(result.pair, now));
    const receipt = await service.trigger(APP, "owner", randomUUID(), result.pair);
    assert.equal(receipt.status, "queued");
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }
});
