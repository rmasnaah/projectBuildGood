/**
 * Generalized Gemini frame classifier for the Evaluation page's optional "AI label
 * pass". Unlike server/vision-check.ts (fixed intrusion booleans, used by the live
 * second check), this scores an arbitrary label set from src/evaluation/labels.ts
 * and is only ever called from the local, owner-only Evaluation page.
 */
import { LABEL_SETS, type LabelSetId } from "../src/evaluation/labels.js";

export type LabelOutcome =
  | { status: "ok"; scores: Record<string, number>; description: string; model: string; elapsedMs: number }
  | { status: "timeout" | "error"; error: string; model: string; elapsedMs: number };

export const DEFAULT_LABEL_MODEL = "gemini-3.8-flash";
/** Unlike the live second check (vision-check.ts), this runs offline on the Evaluation page with
 * no live-alert latency to protect, so it can afford to wait out a slow response instead of
 * giving up right as the model starts "thinking" through a busier frame set. */
export const LABEL_TIMEOUT_MS = 20_000;

function schemaFor(labelSet: LabelSetId) {
  const { labels } = LABEL_SETS[labelSet];
  return {
    type: "OBJECT",
    properties: {
      ...Object.fromEntries(labels.map((l) => [l.key, { type: "NUMBER" }])),
      description: { type: "STRING" },
    },
    required: [...labels.map((l) => l.key), "description"],
  };
}

export function parseLabelResult(labelSet: LabelSetId, text: string): { scores: Record<string, number>; description: string } | null {
  let data: Record<string, unknown>;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || typeof data !== "object") return null;
  const { labels } = LABEL_SETS[labelSet];
  const scores: Record<string, number> = {};
  for (const label of labels) {
    const value = data[label.key];
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    scores[label.key] = Math.max(0, Math.min(1, value));
  }
  const description = typeof data.description === "string" ? data.description.slice(0, 200) : "";
  return { scores, description };
}

export async function classifyLabels(frames: string[], options: {
  apiKey: string; labelSet: LabelSetId; model?: string; timeoutMs?: number; http?: typeof fetch;
}): Promise<LabelOutcome> {
  const model = options.model || DEFAULT_LABEL_MODEL;
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const set = LABEL_SETS[options.labelSet];
  try {
    const response = await (options.http ?? fetch)(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [...frames.map((data) => ({ inlineData: { mimeType: "image/jpeg", data } })), { text: set.instructions }] }],
        // "low" is the cheapest thinking tier this model supports (it cannot disable thinking
        // outright); a plain structured classification like this doesn't need deeper reasoning.
        generationConfig: { responseMimeType: "application/json", responseSchema: schemaFor(options.labelSet), maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: "low" } },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? LABEL_TIMEOUT_MS),
    });
    if (!response.ok) return { status: "error", error: `AI label pass failed (HTTP ${response.status}).`, model, elapsedMs: elapsed() };
    const body = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const parsed = parseLabelResult(options.labelSet, text);
    return parsed ? { status: "ok", ...parsed, model, elapsedMs: elapsed() } : { status: "error", error: "AI label pass returned an unreadable answer.", model, elapsedMs: elapsed() };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { status: timedOut ? "timeout" : "error", error: timedOut ? "AI label pass timed out." : "Could not reach the label model.", model, elapsedMs: elapsed() };
  }
}
