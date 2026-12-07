import assert from "node:assert/strict";
import test from "node:test";
import { createTwilioClient, validPhone } from "./twilio";

const credentials = () => ({ accountSid: `AC${"1".repeat(32)}`, authToken: "dummy-test-token" });
const sid = `SM${"2".repeat(32)}`;
function mockHttp(handler: (url: string, init: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (async (url, init) => handler(String(url), init ?? {})) as typeof fetch;
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

test("Twilio POST uses form encoding and only the intended sender, recipient and text", async () => {
  let calls = 0;
  const client = createTwilioClient(credentials, mockHttp((url, init) => {
    calls++;
    assert.equal(url, `https://api.twilio.com/2010-04-01/Accounts/${credentials().accountSid}/Messages.json`);
    assert.equal(init.method, "POST");
    const headers = new Headers(init.headers);
    assert.equal(headers.get("Content-Type"), "application/x-www-form-urlencoded");
    assert.ok(headers.get("Authorization")?.startsWith("Basic "));
    assert.equal(init.redirect, "error");
    const fields = new URLSearchParams(String(init.body));
    assert.deepEqual([...fields.keys()].sort(), ["Body", "From", "To"]);
    assert.equal(fields.get("From"), "+12025550111");
    assert.equal(fields.get("To"), "+12025550123");
    assert.equal(fields.get("Body"), "AI Guard: + & check entry");
    return json({ sid, status: "queued" }, 201);
  }));
  assert.deepEqual(await client.send("+12025550111", "+12025550123", "AI Guard: + & check entry"), { status: "queued", messageId: sid });
  assert.equal(calls, 1);
});
test("readiness lists only SMS-capable owned senders and makes no POST", async () => {
  const client = createTwilioClient(credentials, mockHttp((url, init) => {
    assert.match(url, /IncomingPhoneNumbers\.json/);
    assert.notEqual(init.method, "POST");
    return json({ incoming_phone_numbers: [
      { phone_number: "+12025550111", friendly_name: "Front camera", capabilities: { sms: true } },
      { phone_number: "+12025550112", capabilities: { sms: false } },
    ] });
  }));
  assert.deepEqual(await client.senders(), [{ phoneNumber: "+12025550111", friendlyName: "Front camera" }]);
  await client.verifySender("+12025550111");
  await assert.rejects(client.verifySender("+12025550112"), /not an SMS-capable/);
});
test("Twilio trial and opt-out failures surface helpful sanitized errors", async () => {
  for (const [code, pattern] of [[21608, /verified recipients/], [21610, /opted out/], [20003, /authentication/]] as const) {
    const client = createTwilioClient(credentials, mockHttp(() => json({ code, message: "provider body must not be returned" }, 400)));
    const result = await client.send("+12025550111", "+12025550123", "Test");
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", pattern);
    assert.doesNotMatch(result.error ?? "", /provider body/);
  }
});
test("timeouts and server errors have unknown outcomes and are never automatically retried", async () => {
  for (const failure of ["timeout", "server"] as const) {
    let calls = 0;
    const client = createTwilioClient(credentials, mockHttp(() => {
      calls++;
      if (failure === "timeout") throw new Error("timeout");
      return json({ code: 20500 }, 500);
    }));
    assert.equal((await client.send("+12025550111", "+12025550123", "Test")).status, "unknown");
    assert.equal(calls, 1);
  }
});
test("missing SIDs and failed message states are never reported as queued", async () => {
  for (const [body, expected] of [[{}, "unknown"], [{ sid, status: "undelivered" }, "failed"]] as const) {
    const client = createTwilioClient(credentials, mockHttp(() => json(body, 201)));
    assert.equal((await client.send("+12025550111", "+12025550123", "Test")).status, expected);
  }
});
test("invalid configuration and input make no network request", async () => {
  let calls = 0;
  const http = mockHttp(() => { calls++; throw new Error("must not fetch"); });
  const client = createTwilioClient(() => ({}), http);
  assert.equal(client.configured(), false);
  await assert.rejects(client.senders(), /server secrets/);
  assert.equal((await client.send("invalid", "+12025550123", "Test")).status, "failed");
  assert.equal(calls, 0);
  assert.equal(validPhone("+12025550123"), true);
  assert.equal(validPhone("2025550123"), false);
});
