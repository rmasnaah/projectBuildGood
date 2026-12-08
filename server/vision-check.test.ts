import { test } from "node:test";
import assert from "node:assert/strict";
import { checkFrames, followUpMessage, parseVisionResult, validFrames, VISION_SIGNALS } from "./vision-check";

const frame = "A".repeat(200);
const answer = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  ...Object.fromEntries(VISION_SIGNALS.map((s) => [s, false])),
  objects_in_hands: [], description: "A person stands at the door.", confidence: "medium", ...overrides,
});
const geminiReply = (text: string, status = 200) => async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status });

test("frames must be 1-6 base64 strings", () => {
  assert.equal(validFrames([frame]), true);
  assert.equal(validFrames([]), false);
  assert.equal(validFrames(Array(7).fill(frame)), false);
  assert.equal(validFrames(["not base64!" + frame]), false);
});

test("a structured answer is parsed and a follow-up is written only when something is seen", () => {
  const quiet = parseVisionResult(answer())!;
  assert.equal(followUpMessage(quiet), null);
  const prying = parseVisionResult(answer({ holding_tool: true, prying_lock: true, objects_in_hands: ["crowbar"], confidence: "high" }))!;
  const text = followUpMessage(prying)!;
  assert.match(text, /possible holding a tool, prying at the lock/);
  assert.match(text, /crowbar/);
  assert.match(text, /Not confirmed/);
  assert.ok(text.length <= 320);
});

test("malformed answers are rejected", () => {
  assert.equal(parseVisionResult("not json"), null);
  assert.equal(parseVisionResult(answer({ prying_lock: "yes" })), null);
  assert.equal(parseVisionResult(answer({ confidence: "certain" })), null);
});

test("checkFrames sends the frames and returns the parsed result", async () => {
  let sent: any;
  const outcome = await checkFrames([frame], { apiKey: "k", model: "m", http: (async (url: string, init: RequestInit) => {
    sent = { url, body: JSON.parse(String(init.body)), key: (init.headers as Record<string, string>)["x-goog-api-key"] };
    return geminiReply(answer({ kicking_door: true }))();
  }) as typeof fetch });
  assert.equal(outcome.status, "ok");
  assert.equal(outcome.status === "ok" && outcome.result.signals.kicking_door, true);
  assert.match(sent.url, /models\/m:generateContent$/);
  assert.equal(sent.key, "k");
  assert.equal(sent.body.contents[0].parts[0].inlineData.mimeType, "image/jpeg");
});

test("HTTP errors and timeouts are reported, never thrown", async () => {
  const failed = await checkFrames([frame], { apiKey: "k", http: geminiReply("", 500) as typeof fetch });
  assert.equal(failed.status, "error");
  const slow = (async (_u: string, init: RequestInit) => new Promise<Response>((_, reject) =>
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
  const timedOut = await checkFrames([frame], { apiKey: "k", http: slow, timeoutMs: 20 });
  assert.equal(timedOut.status, "timeout");
});
