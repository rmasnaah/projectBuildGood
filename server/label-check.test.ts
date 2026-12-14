import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyLabels, parseLabelResult } from "./label-check";
import { LABEL_SETS } from "../src/evaluation/labels";

const frame = "A".repeat(200);
const answer = (labelSet: "activity" | "intrusion", overrides: Record<string, unknown> = {}) => JSON.stringify({
  ...Object.fromEntries(LABEL_SETS[labelSet].labels.map((l) => [l.key, 0])),
  description: "A person stands in the room.", ...overrides,
});
const geminiReply = (text: string, status = 200) => async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status });

test("a structured answer is parsed with scores clamped to 0-1", () => {
  const parsed = parseLabelResult("activity", answer("activity", { possible_fall: 1.4, standing: -0.2 }))!;
  assert.equal(parsed.scores.possible_fall, 1);
  assert.equal(parsed.scores.standing, 0);
  assert.equal(parsed.description, "A person stands in the room.");
});

test("malformed answers are rejected", () => {
  assert.equal(parseLabelResult("activity", "not json"), null);
  assert.equal(parseLabelResult("activity", answer("activity", { standing: "high" })), null);
  assert.equal(parseLabelResult("activity", JSON.stringify({ standing: 0.5 })), null); // missing required keys
});

test("classifyLabels sends the frames and label-set schema, and returns parsed scores", async () => {
  let sent: any;
  const outcome = await classifyLabels([frame], {
    apiKey: "k", labelSet: "intrusion", model: "m", http: (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)), key: (init.headers as Record<string, string>)["x-goog-api-key"] };
      return geminiReply(answer("intrusion", { weapon_visible: 0.9 }))();
    }) as typeof fetch,
  });
  assert.equal(outcome.status, "ok");
  assert.equal(outcome.status === "ok" && outcome.scores.weapon_visible, 0.9);
  assert.match(sent.url, /models\/m:generateContent$/);
  assert.equal(sent.key, "k");
  assert.deepEqual(Object.keys(sent.body.generationConfig.responseSchema.properties).sort(), [...LABEL_SETS.intrusion.labels.map((l) => l.key), "description"].sort());
});

test("HTTP errors and timeouts are reported, never thrown", async () => {
  const failed = await classifyLabels([frame], { apiKey: "k", labelSet: "activity", http: geminiReply("", 500) as typeof fetch });
  assert.equal(failed.status, "error");
  const slow = (async (_u: string, init: RequestInit) => new Promise<Response>((_, reject) =>
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
  const timedOut = await classifyLabels([frame], { apiKey: "k", labelSet: "activity", http: slow, timeoutMs: 20 });
  assert.equal(timedOut.status, "timeout");
});
