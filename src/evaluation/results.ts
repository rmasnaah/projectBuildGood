import { MOVEMENT_RULE } from "./movement";
import type { ClipLabelRun } from "./labels";

export type ExpectedBehavior = "unlabeled" | "normal" | "gesture" | "unknown";
export type EvaluationSplit = "tuning" | "held-out";
export type Sample = { time: number; tracked: boolean; displacement: number | null; candidate: boolean };
export type ClipResult = {
  rule: string;
  analyzedAt: string;
  duration: number;
  samples: number;
  trackedSamples: number;
  coverage: number;
  candidateTimes: number[];
  thresholdCrossings: number;
};
export type TestClip = {
  id: string;
  name: string;
  size: number;
  lastModified: number;
  expected: ExpectedBehavior;
  split: EvaluationSplit;
  notes: string;
  onset: number;
  end: number;
  duration?: number;
  result?: ClipResult;
  /** Optional, opt-in: the most recent AI label pass (sends frames to Gemini). Overwritten on rerun. */
  labelRun?: ClipLabelRun;
};

export const EVALUATION_RULE = `${MOVEMENT_RULE}-sampled15fps`;
export const SAMPLE_FPS = 15;

export function validateWindow(clip: TestClip): string | null {
  if (clip.expected !== "gesture") return null;
  if (!Number.isFinite(clip.onset) || !Number.isFinite(clip.end) ||
    clip.onset < 0 || clip.end <= clip.onset ||
    (clip.duration !== undefined && clip.end > clip.duration)) {
    return "Set an action start and end within the clip, with end after start.";
  }
  return null;
}

export type Outcome = "unlabeled" | "not-run" | "unknown" | "flagged-gesture" | "missed-gesture" | "false-flag" | "no-flag";
export function outcome(clip: TestClip): Outcome {
  if (!clip.result) return "not-run";
  if (clip.expected === "unlabeled") return "unlabeled";
  // Keep historical runs for export/review, but never mix detectors in metrics.
  if (clip.result.rule !== EVALUATION_RULE) return "unknown";
  // Poor tracking must never be counted as a successful normal/non-event result.
  if (clip.expected === "unknown" || clip.result.coverage < 0.8 || validateWindow(clip)) return "unknown";
  if (clip.expected === "normal") return clip.result.candidateTimes.length ? "false-flag" : "no-flag";
  return clip.result.candidateTimes.some((t) => t >= clip.onset && t <= clip.end) ? "flagged-gesture" : "missed-gesture";
}

export function actionDelay(clip: TestClip): number | null {
  if (outcome(clip) !== "flagged-gesture") return null;
  const first = clip.result!.candidateTimes.find((t) => t >= clip.onset && t <= clip.end);
  return first === undefined ? null : first - clip.onset;
}

export function summarize(clips: TestClip[], split: EvaluationSplit) {
  const selected = clips.filter((clip) => clip.split === split);
  const count = (value: Outcome) => selected.filter((clip) => outcome(clip) === value).length;
  const normal = selected.filter((clip) => clip.expected === "normal" && clip.result && outcome(clip) !== "unknown");
  const hours = normal.reduce((sum, clip) => sum + clip.result!.duration, 0) / 3600;
  const falseCandidates = normal.reduce((sum, clip) => sum + clip.result!.candidateTimes.length, 0);
  return {
    total: selected.length,
    analyzed: selected.filter((clip) => clip.result).length,
    flaggedGestures: count("flagged-gesture"),
    missedGestures: count("missed-gesture"),
    falseFlagClips: count("false-flag"),
    noFlagClips: count("no-flag"),
    unknown: count("unknown"),
    unlabeled: count("unlabeled"),
    normalSeconds: hours * 3600,
    falseCandidatesPerHour: hours > 0 ? falseCandidates / hours : null,
  };
}
