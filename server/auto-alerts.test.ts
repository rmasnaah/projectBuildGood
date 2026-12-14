import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAutoAlertService, validateBurst } from "./auto-alerts";
import { AUTO_ALERT_MESSAGE, SMS_REPEAT_MS, createBurstTracker, type Burst } from "../src/alerts/policy";
import { TRIAL_ROUTE_KEY } from "../src/alerts/sms";

const APP = "00000000-0000-4000-8000-000000000000";
const burst = (time: number): Burst => ({ id: randomUUID(), occurredAt: time, speed: 2 });
async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ai-guard-alert-test-"));
  return { file: path.join(dir, "ledger.json"), cleanup: () => rm(dir, { recursive: true, force: true }) };
}
test("burst validation rejects stale, future, too-slow, and malformed bursts", () => {
  const now = 1_000_000;
  assert.ok(validateBurst(burst(now), now));
  for (const change of [
    (b: Burst) => { b.speed = 1.05; },
    (b: Burst) => { b.occurredAt = now - 70_000; },
    (b: Burst) => { b.occurredAt = now + 30_000; },
    (b: Burst) => { (b as unknown as { id: string }).id = "not-a-uuid"; },
  ]) {
    const value = burst(now); change(value); assert.equal(validateBurst(value, now), false);
  }
  assert.equal(validateBurst(null, now), false);
  assert.equal(validateBurst([burst(now)], now), false);
});
test("automatic send uses the fixed approved message and saved route with the incident ID", async () => {
  const f = await fixture();
  try {
    const id = randomUUID();
    const service = createAutoAlertService(f.file, async (from, to, message, incidentId) => {
      assert.equal(from, APP);
      assert.equal(to, "owner");
      assert.equal(message, AUTO_ALERT_MESSAGE);
      assert.equal(incidentId, id);
      return { status: "queued", messageId: "provider-message" };
    }, () => 100_000);
    const receipt = await service.trigger(APP, "owner", id, burst(100_000));
    assert.equal(receipt.status, "queued");
    assert.equal(receipt.messageId, "provider-message");
    assert.equal(receipt.nextAllowedAt, 100_000 + SMS_REPEAT_MS);
    assert.ok(receipt.burstTimes?.length === 1);
  } finally { await f.cleanup(); }
});
test("concurrent and repeated requests send once and survive service recreation", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const proxy = async () => { calls++; return { status: "queued" as const, messageId: "message" }; };
    const service = createAutoAlertService(f.file, proxy, () => 100_000);
    const id = randomUUID(), one = burst(100_000);
    await Promise.all([service.trigger(APP, "owner", id, one), service.trigger(APP, "owner", id, one)]);
    assert.equal(calls, 1);
    const restarted = createAutoAlertService(f.file, proxy, () => 100_500);
    assert.equal((await restarted.trigger(APP, "owner", id, one)).status, "queued");
    assert.equal((await restarted.trigger(APP, "owner", randomUUID(), burst(100_500))).status, "suppressed");
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }
});
test("a fresh burst can send after the five-minute limit, but a reused burst cannot", async () => {
  const f = await fixture();
  try {
    let now = 100_000, calls = 0;
    const service = createAutoAlertService(f.file, async () => { calls++; return { status: "queued", messageId: "message" }; }, () => now);
    const one = burst(now);
    await service.trigger(APP, "owner", randomUUID(), one);
    now += SMS_REPEAT_MS;
    assert.equal((await service.trigger(APP, "owner", randomUUID(), one)).status, "suppressed");
    assert.equal((await service.trigger(APP, "owner", randomUUID(), burst(now))).status, "queued");
    assert.equal(calls, 2);
  } finally { await f.cleanup(); }
});
test("failed and ambiguous provider results never appear queued", async () => {
  const f = await fixture();
  try {
    for (const status of ["failed", "unknown"] as const) {
      const service = createAutoAlertService(`${f.file}-${status}`, async () => ({
        status, error: "Simulated provider failure",
      }), () => 100_000);
      assert.equal((await service.trigger(APP, "owner", randomUUID(), burst(100_000))).status, status);
    }
  } finally { await f.cleanup(); }
});
test("ambiguous provider failures are unknown and do not allow immediate retries", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const service = createAutoAlertService(f.file, async () => { calls++; throw new Error("timeout"); }, () => 100_000);
    const receipt = await service.trigger(APP, "owner", randomUUID(), burst(100_000));
    assert.equal(receipt.status, "unknown");
    assert.equal((await service.trigger(APP, "owner", randomUUID(), burst(100_000))).status, "suppressed");
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }
});
test("corrupt safety storage fails closed without contacting the provider", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    await writeFile(f.file, "{broken");
    const service = createAutoAlertService(f.file, async () => { calls++; throw new Error(); });
    await assert.rejects(service.trigger(APP, "owner", randomUUID(), burst(Date.now())));
    assert.equal(calls, 0);
    assert.equal(await readFile(f.file, "utf8"), "{broken");
  } finally { await f.cleanup(); }
});
test("a single live-style burst triggers a request without any clip approval state", async () => {
  const f = await fixture();
  try {
    let now = 100_000, calls = 0;
    const service = createAutoAlertService(f.file, async () => {
      calls++;
      return { status: "queued", messageId: "queued-not-delivered" };
    }, () => now);
    const tracker = createBurstTracker();
    const result = tracker.update(2, now)!;
    assert.ok(result.burst);
    assert.ok(validateBurst(result.burst, now));
    const receipt = await service.trigger(APP, "owner", randomUUID(), result.burst);
    assert.equal(receipt.status, "queued");
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }
});
test("changing Twilio sender cannot bypass the recipient's five-minute limit", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const service = createAutoAlertService(f.file, async () => {
      calls++; return { status: "queued", messageId: "message" };
    }, () => 100_000);
    await service.trigger("sender-1", "same-recipient", randomUUID(), burst(100_000));
    assert.equal((await service.trigger("sender-2", "same-recipient", randomUUID(), burst(100_000))).status, "suppressed");
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }
});
test("trial and standard routes share the same recipient repeat limit and retain mode labels", async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const service = createAutoAlertService(f.file, async (from) => {
      assert.equal(from, TRIAL_ROUTE_KEY);
      calls++; return { status: "queued", messageId: "trial-preset" };
    }, () => 100_000);
    const trial = await service.trigger(TRIAL_ROUTE_KEY, "same-recipient", randomUUID(), burst(100_000));
    assert.equal(trial.status, "queued"); assert.equal(trial.mode, "trial");
    const standard = await service.trigger("standard-sender", "same-recipient", randomUUID(), burst(100_000));
    assert.equal(standard.status, "suppressed"); assert.equal(standard.mode, "standard");
    assert.equal(calls, 1);
  } finally { await f.cleanup(); }
});
