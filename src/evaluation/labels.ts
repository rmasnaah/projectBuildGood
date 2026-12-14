/**
 * Label sets for the optional AI label pass (Evaluation page). Shared between the
 * client (rendering, frame sampling) and the server (Gemini prompt/schema), so the
 * label keys and order never drift between the two.
 *
 * Unlike the movement-rule evaluation, running a label pass sends real JPEG frames
 * from the attached video to the Gemini API. It needs its own consent and is never
 * triggered automatically.
 */

export type LabelSetId = "activity" | "intrusion";

export type LabelDef = { key: string; title: string; alert?: boolean };

export const LABEL_SETS: Record<LabelSetId, { title: string; instructions: string; labels: LabelDef[] }> = {
  activity: {
    title: "Activity / wellness",
    instructions:
      "These are consecutive still frames, closely spaced in time, from a home camera. Score each label below from 0 to 1 for how well it describes the person's posture or activity across these frames; scores are independent and do not need to sum to 1. Use possible_fall only when a sudden, uncontrolled drop or loss of support may be visible — not for someone sitting or lying down on purpose. Give a one-sentence neutral description of what is visible.",
    labels: [
      { key: "standing", title: "Standing" },
      { key: "walking", title: "Walking" },
      { key: "sitting", title: "Sitting" },
      { key: "using_object", title: "Using an object" },
      { key: "lying_resting", title: "Lying / resting" },
      { key: "possible_fall", title: "Possible fall · review", alert: true },
      { key: "no_person", title: "No person visible" },
      { key: "unclear", title: "Unclear / other" },
    ],
  },
  intrusion: {
    title: "Intrusion signals",
    instructions:
      "These are consecutive still frames, closely spaced in time, from a home security camera the owner points at their own front door. Faces may be visible; do not try to identify anyone. Score each label below from 0 to 1 for how clearly the frames show it — including fast, sub-second actions such as a kick that only one or two frames may catch mid-motion. Scores are independent and do not need to sum to 1. Give a one-sentence neutral description of what is visible.",
    labels: [
      { key: "holding_tool", title: "Holding a tool", alert: true },
      { key: "prying_lock", title: "Prying lock or door frame", alert: true },
      { key: "kicking_door", title: "Kicking the door", alert: true },
      { key: "breaking_glass", title: "Breaking glass", alert: true },
      { key: "pouring_liquid", title: "Pouring liquid", alert: true },
      { key: "weapon_visible", title: "Possible weapon", alert: true },
      { key: "no_person", title: "No person visible" },
      { key: "unclear", title: "Unclear / other" },
    ],
  },
};

/**
 * Video is sampled in fixed, non-overlapping windows; each window is one Gemini call with
 * `framesPerWindow` frames spread evenly across it. Lower `windowSeconds` (with the same or
 * more frames per window) packs samples closer together in time, at the cost of more windows
 * (more Gemini calls) per clip. "standard" samples roughly once a second — enough for sustained
 * activity, but a fast action (a kick: wind-up to impact to recoil in well under a second) can
 * fall entirely between two samples. "dense" samples about 5x closer together, so a sub-second
 * action is far more likely to land inside a sampled frame — at roughly 4-5x the cost and
 * wall-clock time of "standard" for the same clip, since it makes roughly 4-5x as many calls.
 */
export type SampleDensity = "standard" | "dense";
export const SAMPLE_PRESETS: Record<SampleDensity, { title: string; windowSeconds: number; framesPerWindow: number; description: string }> = {
  standard: {
    title: "Standard · ~1 frame/sec",
    windowSeconds: 4, framesPerWindow: 4,
    description: "Cheapest and fastest. Good for sustained activity; may miss anything that happens in under about a second.",
  },
  dense: {
    title: "Dense · ~5 frames/sec",
    windowSeconds: 1.2, framesPerWindow: 6,
    description: "For fast, sub-second actions (a kick, a punch, a swing) a standard pass can miss entirely. Roughly 4-5x the cost and time of standard for the same clip.",
  },
};

/**
 * Rough, clearly-labeled cost estimate only (not a billing figure): a small per-image
 * input cost plus a small fixed output cost, in the ballpark of a Flash-tier model.
 */
const EST_INPUT_PER_IMAGE_USD = 0.00025;
const EST_OUTPUT_PER_CALL_USD = 0.0002;
export function estimateCostUsd(frameCount: number): number {
  return frameCount * EST_INPUT_PER_IMAGE_USD + EST_OUTPUT_PER_CALL_USD;
}

/** Rough total estimate for a whole clip at a given density, for upfront display before running. */
export function estimateClipCostUsd(durationSeconds: number, density: SampleDensity): number {
  const preset = SAMPLE_PRESETS[density];
  const windows = Math.max(1, Math.ceil(durationSeconds / preset.windowSeconds));
  return windows * estimateCostUsd(preset.framesPerWindow);
}

export type LabelWindowResult = {
  start: number;
  end: number;
  frames: number;
  scores: Record<string, number>;
  description: string;
  model: string;
  elapsedMs: number;
  estCostUsd: number;
  status: "ok" | "timeout" | "error" | "skipped";
  error?: string;
  /** Local frame-difference score (0-255 scale); set whenever the motion pre-filter is on,
   * whether or not it ended up skipping this window. See motionPrefilter.ts. */
  motionScore?: number;
};

export type ClipLabelRun = {
  labelSet: LabelSetId;
  density: SampleDensity;
  motionPrefilter: boolean;
  analyzedAt: string;
  windows: LabelWindowResult[];
};

/** Ranked, descending; ties keep label-set order. */
export function rankScores(labelSet: LabelSetId, scores: Record<string, number>): (LabelDef & { score: number })[] {
  return LABEL_SETS[labelSet].labels
    .map((label) => ({ ...label, score: scores[label.key] ?? 0 }))
    .sort((a, b) => b.score - a.score);
}
