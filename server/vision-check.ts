/**
 * Second-opinion vision check on face-masked frames (Gemini, REST generateContent).
 * Runs only around a flag. It can raise an alert's severity; it never cancels or delays one.
 * Output is "possible activity", never verification.
 */
export const VISION_SIGNALS = ["holding_tool", "prying_lock", "kicking_door", "breaking_glass", "pouring_liquid", "weapon_visible"] as const;
export type VisionSignal = typeof VISION_SIGNALS[number];
export type VisionResult = {
  signals: Record<VisionSignal, boolean>;
  objectsInHands: string[];
  description: string;
  confidence: "low" | "medium" | "high";
};
export type VisionOutcome =
  | { status: "ok"; result: VisionResult; model: string; elapsedMs: number }
  | { status: "timeout" | "error"; error: string; model: string; elapsedMs: number };

export const DEFAULT_VISION_MODEL = "gemini-3.8-flash";
// A real request sends up to MAX_FRAMES full images, not one tiny test frame --
// 6s was tuned against the latter and timed out under real multi-frame payloads.
// Needs the function's own maxDuration raised to match (see vercel.json).
export const VISION_TIMEOUT_MS = 20_000;
export const MAX_FRAMES = 6;
/** Base64 length cap per frame (~225 KB JPEG). */
export const MAX_FRAME_CHARS = 300_000;

const SIGNAL_LABELS: Record<VisionSignal, string> = {
  holding_tool: "holding a tool",
  prying_lock: "prying at the lock or door frame",
  kicking_door: "kicking the door",
  breaking_glass: "breaking glass",
  pouring_liquid: "pouring liquid from a container",
  weapon_visible: "a possible weapon",
};

const PROMPT = `These are consecutive still frames (about 0.5 s apart) from a home security camera the owner points at their own front door.
Faces are blacked out on purpose; do not try to identify anyone.
Report only what is visible in the frames. For each signal, answer true only if the frames show it:
- holding_tool: a person holds a tool such as a crowbar, pry bar, screwdriver or hammer
- prying_lock: a person is working at the lock, latch or door frame with a tool or hands
- kicking_door: a person kicks the door
- breaking_glass: glass is being struck or broken
- pouring_liquid: a person pours liquid from a can, bottle or container
- weapon_visible: a gun, knife or similar weapon is visible
List objects held in hands, give a one-sentence neutral description, and your confidence.`;

const SCHEMA = {
  type: "OBJECT",
  properties: {
    ...Object.fromEntries(VISION_SIGNALS.map((s) => [s, { type: "BOOLEAN" }])),
    objects_in_hands: { type: "ARRAY", items: { type: "STRING" } },
    description: { type: "STRING" },
    confidence: { type: "STRING", enum: ["low", "medium", "high"] },
  },
  required: [...VISION_SIGNALS, "objects_in_hands", "description", "confidence"],
};

export function validFrames(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= MAX_FRAMES &&
    value.every((f) => typeof f === "string" && f.length > 100 && f.length <= MAX_FRAME_CHARS && /^[A-Za-z0-9+/]+=*$/.test(f));
}

export function parseVisionResult(text: string): VisionResult | null {
  let data: Record<string, unknown>;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || typeof data !== "object") return null;
  if (!VISION_SIGNALS.every((s) => typeof data[s] === "boolean")) return null;
  const confidence = data.confidence;
  if (confidence !== "low" && confidence !== "medium" && confidence !== "high") return null;
  return {
    signals: Object.fromEntries(VISION_SIGNALS.map((s) => [s, data[s] as boolean])) as Record<VisionSignal, boolean>,
    objectsInHands: Array.isArray(data.objects_in_hands) ? data.objects_in_hands.filter((o): o is string => typeof o === "string").map((o) => o.slice(0, 40)).slice(0, 5) : [],
    description: typeof data.description === "string" ? data.description.slice(0, 200) : "",
    confidence,
  };
}

export function positiveSignals(result: VisionResult): VisionSignal[] {
  return VISION_SIGNALS.filter((s) => result.signals[s]);
}

/** Follow-up SMS text (standard mode only), or null when the check found nothing worth raising. */
export function followUpMessage(result: VisionResult): string | null {
  const found = positiveSignals(result);
  if (!found.length) return null;
  const what = found.map((s) => SIGNAL_LABELS[s]).join(", ");
  const objects = result.objectsInHands.length ? ` Objects in hands: ${result.objectsInHands.join(", ")}.` : "";
  return `First Guard update: second check sees possible ${what} at your door (${result.confidence} confidence).${objects} Not confirmed. Review the app now.`.slice(0, 320);
}

export async function checkFrames(frames: string[], options: { apiKey: string; model?: string; timeoutMs?: number; http?: typeof fetch }): Promise<VisionOutcome> {
  const model = options.model || DEFAULT_VISION_MODEL;
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  try {
    const response = await (options.http ?? fetch)(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [...frames.map((data) => ({ inlineData: { mimeType: "image/jpeg", data } })), { text: PROMPT }] }],
        // "low" is the cheapest thinking tier this model supports (it cannot disable thinking
        // outright); cutting reasoning tokens here also helps latency against the tight budget below.
        generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA, maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: "low" } },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? VISION_TIMEOUT_MS),
    });
    if (!response.ok) return { status: "error", error: `Vision check failed (HTTP ${response.status}).`, model, elapsedMs: elapsed() };
    const body = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const result = parseVisionResult(text);
    return result ? { status: "ok", result, model, elapsedMs: elapsed() } : { status: "error", error: "Vision check returned an unreadable answer.", model, elapsedMs: elapsed() };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { status: timedOut ? "timeout" : "error", error: timedOut ? "Vision check timed out." : "Could not reach the vision model.", model, elapsedMs: elapsed() };
  }
}
