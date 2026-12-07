import assert from "node:assert/strict";
import test from "node:test";
import { hasSmsConsent, parseSmsSettings } from "./sms-settings";
import { sameSmsSettings, smsRouteKey, TRIAL_ROUTE_KEY } from "../src/alerts/sms";

test("trial route needs no owned sender and discards an injected sender", () => {
  const settings = parseSmsSettings({ mode: "trial", phone: "+12025550123", from: "+12025550111" })!;
  assert.deepEqual(settings, { mode: "trial", phone: "+12025550123", from: "" });
  assert.equal(smsRouteKey(settings), TRIAL_ROUTE_KEY);
});
test("trial requires international +1 format while standard requires an owned-sender format", () => {
  for (const input of [
    { mode: "trial", phone: "+442071838750" },
    { mode: "trial", phone: "2025550123" },
    { mode: "standard", phone: "+12025550123", from: "" },
    { phone: "+12025550123", from: "+12025550111" },
    { mode: "unknown", phone: "+12025550123" },
  ]) assert.equal(parseSmsSettings(input), null);
  assert.ok(parseSmsSettings({ mode: "standard", phone: "+442071838750", from: "+12025550111" }));
});
test("trial consent requires a separate explicit verification and preset acknowledgment", () => {
  const trial = parseSmsSettings({ mode: "trial", phone: "+12025550123" })!;
  assert.equal(hasSmsConsent({ consent: true }, trial), false);
  assert.equal(hasSmsConsent({ trialAcknowledged: true }, trial), false);
  assert.equal(hasSmsConsent({ consent: true, trialAcknowledged: true }, trial), true);
  const standard = { mode: "standard" as const, phone: "+12025550123", from: "+12025550111" };
  assert.equal(hasSmsConsent({ consent: true }, standard), true);
  assert.equal(sameSmsSettings(trial, standard), false);
  assert.equal(sameSmsSettings(trial, { ...trial, phone: "+12025550124" }), false);
});
