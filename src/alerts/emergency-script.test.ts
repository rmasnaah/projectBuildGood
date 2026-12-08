import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCallScriptSms, type EscalationIncident, type PropertyInfo } from "./emergency-script";

const property: PropertyInfo = {
  address: "123 Example St, Ann Arbor, MI",
  crossStreet: "Elm Ave",
  entrance: "front door",
  localDispatchPhone: "(555) 010-0000",
  responderNotes: "dog inside",
  timeZone: "America/Detroit",
};
// 2026-12-08 07:13:00 UTC = 2:13 AM in Detroit.
const base = Date.UTC(2026, 11, 8, 7, 13, 0);
const incident: EscalationIncident = {
  lingerStartedAt: base, lingerSeconds: 41.6, lockWorkAt: base + 50_000,
  tool: "crowbar", kickTimes: [base + 70_000, base + 75_000], peopleSeen: 1,
};

test("script gives the address, cross street, stage times in the property's time zone and kick count", () => {
  const sms = buildCallScriptSms(property, incident);
  assert.match(sms, /CALL 911 now/);
  assert.match(sms, /123 Example St, Ann Arbor, MI, near Elm Ave/);
  assert.match(sms, /for about 42 seconds starting 2:13 AM/);
  assert.match(sms, /with a possible crowbar at 2:13 AM/);
  assert.match(sms, /kicking the door 2 times, last at 2:14 AM/);
  assert.match(sms, /call \(555\) 010-0000 \(police for that address\)/);
  assert.match(sms, /Note: dog inside\./);
});

test("script never claims a confirmed crime and omits a tool the detector did not name", () => {
  const sms = buildCallScriptSms({ ...property, localDispatchPhone: undefined, responderNotes: undefined, crossStreet: undefined },
    { ...incident, tool: undefined, kickTimes: [base + 70_000], peopleSeen: 2 });
  assert.match(sms, /possible break-in/);
  assert.match(sms, /not confirmed/);
  assert.match(sms, /working at the lock with hands/);
  assert.match(sms, /kicking the door 1 time,/);
  assert.match(sms, /at least 2 people/);
  assert.doesNotMatch(sms, /NOT near home|Note:|near Elm/);
});
