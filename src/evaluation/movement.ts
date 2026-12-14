/** Shared timestamp-aware rule for live monitoring and offline evaluation. */
export const MOVEMENT_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24] as const;
// Normalized image-coordinate units/second. Equivalent to 0.07 at 15 fps,
// not a physical speed or a validated security threshold.
export const MOVEMENT_THRESHOLD = 1.05;
export const CANDIDATE_COOLDOWN_MS = 90_000;
export const MAX_SAMPLE_GAP_MS = 250;
export const MOVEMENT_RULE = "pose-speed-1.05-gap250ms-cooldown90s-v2";

// Body-region split used only to label which part of the body drove a burst
// (see classifyMovementRegion). Kept separate from MOVEMENT_JOINTS above so
// adding leg tracking here cannot change the burst/SMS threshold behavior.
export const ARM_JOINTS = [11, 12, 13, 14, 15, 16] as const;
export const LEG_JOINTS = [25, 26, 27, 28] as const;
export const TORSO_JOINTS = [23, 24] as const;
const MIN_REGION_VISIBILITY = 0.5;
const REGION_ACTIVITY_FLOOR = 0.3;

export type PosePoint = { x: number; y: number; visibility?: number };
export type JointPositions = number[][];

export function jointPositions(landmarks: PosePoint[]): JointPositions | null {
  if (landmarks.length < 25) return null;
  const active = MOVEMENT_JOINTS.map((index) => [landmarks[index].x, landmarks[index].y]);
  return active.every((point) => point.every(Number.isFinite)) ? active : null;
}

/** Same idea as jointPositions, for an arbitrary joint subset. Returns null
 * when any of those landmarks is missing, non-finite, or (per MediaPipe's own
 * confidence) too likely occluded to trust -- e.g. legs out of frame behind
 * furniture -- rather than letting noisy estimates decide the region label. */
export function regionPositions(landmarks: PosePoint[], indices: readonly number[]): JointPositions | null {
  if (landmarks.length <= Math.max(...indices)) return null;
  const points = indices.map((index) => landmarks[index]);
  const valid = points.every((point) =>
    Number.isFinite(point.x) && Number.isFinite(point.y) &&
    (point.visibility === undefined || point.visibility >= MIN_REGION_VISIBILITY));
  return valid ? points.map((point) => [point.x, point.y]) : null;
}

export type MovementRegion = "legs" | "arms" | "torso" | "whole-body";

/** Best-effort label for which body region moved fastest, from relative
 * displacement speed only -- not a trained action classifier, and never a
 * literal "kick" or "punch" detector. */
export function classifyMovementRegion(speeds: { arms: number | null; legs: number | null; torso: number | null }): MovementRegion | null {
  const known = (Object.entries(speeds) as [MovementRegion, number | null][])
    .filter((entry): entry is [MovementRegion, number] => entry[1] !== null && Number.isFinite(entry[1]));
  if (known.length === 0) return null;
  known.sort((a, b) => b[1] - a[1]);
  const [topRegion, topSpeed] = known[0];
  if (topSpeed < REGION_ACTIVITY_FLOOR) return null;
  const secondSpeed = known[1]?.[1] ?? 0;
  if (secondSpeed > topSpeed * 0.75) return "whole-body";
  return topRegion;
}

export function regionLabel(region: MovementRegion): string {
  switch (region) {
    case "legs": return "Leg movement was the dominant motion (consistent with kicking or stepping, not confirmed).";
    case "arms": return "Arm/upper-body movement was the dominant motion.";
    case "torso": return "Hip/torso movement was the dominant motion.";
    case "whole-body": return "Movement was spread across arms, hips, and legs.";
  }
}

/** Same per-frame gap/reset rules as createMovementDetector, run in parallel
 * so adding this cannot change the burst detector's own state machine. */
export function createRegionTracker() {
  let previous: { arms: JointPositions | null; legs: JointPositions | null; torso: JointPositions | null; timeMs: number } | null = null;
  let lastTimeMs: number | null = null;
  return {
    update(landmarks: PosePoint[] | null, timeMs: number): MovementRegion | null {
      if (!Number.isFinite(timeMs)) { previous = null; return null; }
      if (lastTimeMs === timeMs) return null;
      if (lastTimeMs !== null && timeMs < lastTimeMs) previous = null;
      lastTimeMs = timeMs;
      if (!landmarks) { previous = null; return null; }
      const arms = regionPositions(landmarks, ARM_JOINTS);
      const legs = regionPositions(landmarks, LEG_JOINTS);
      const torso = regionPositions(landmarks, TORSO_JOINTS);
      const before = previous;
      previous = { arms, legs, torso, timeMs };
      if (!before || timeMs - before.timeMs > MAX_SAMPLE_GAP_MS) return null;
      const dt = timeMs - before.timeMs;
      const speedOf = (current: JointPositions | null, prior: JointPositions | null) =>
        current && prior ? averageDisplacement(current, prior) * 1000 / dt : null;
      return classifyMovementRegion({
        arms: speedOf(arms, before.arms),
        legs: speedOf(legs, before.legs),
        torso: speedOf(torso, before.torso),
      });
    },
  };
}

export function averageDisplacement(current: JointPositions, previous: JointPositions): number {
  return current.reduce((sum, point, index) =>
    sum + Math.hypot(point[0] - previous[index][0], point[1] - previous[index][1]), 0) / current.length;
}

export function movementScore(speed: number): number {
  // Retain the old 15 fps score scale. This is not a threat probability.
  return Math.min(0.97, speed * (5.2 / 15));
}

export function canFlag(speed: number, nowMs: number, lastFlagMs: number): boolean {
  return Number.isFinite(speed) && Number.isFinite(nowMs) &&
    speed > MOVEMENT_THRESHOLD && nowMs - lastFlagMs > CANDIDATE_COOLDOWN_MS;
}

export type MovementReading = { speed: number; score: number; crossed: boolean; candidate: boolean };

/** One instance per camera session/clip. Timestamps are media time in milliseconds.
 * Missing poses and gaps >250ms break comparisons but do not clear cooldown.
 * Duplicate timestamps are ignored; a backwards timestamp starts a new timeline.
 */
export function createMovementDetector() {
  let previous: { positions: JointPositions; timeMs: number } | null = null;
  let lastTimeMs: number | null = null;
  let lastFlagMs = -Infinity;
  return {
    update(positions: JointPositions | null, timeMs: number): MovementReading | null {
      if (!Number.isFinite(timeMs)) { previous = null; return null; }
      if (lastTimeMs === timeMs) return null;
      if (lastTimeMs !== null && timeMs < lastTimeMs) {
        previous = null;
        lastFlagMs = -Infinity;
      }
      lastTimeMs = timeMs;
      if (!positions || positions.length !== MOVEMENT_JOINTS.length ||
        !positions.every((point) => point.length === 2 && point.every(Number.isFinite))) {
        previous = null;
        return null;
      }
      const before = previous;
      // Snapshot so callers cannot mutate the comparison baseline.
      previous = { positions: positions.map((point) => [...point]), timeMs };
      if (!before || timeMs - before.timeMs > MAX_SAMPLE_GAP_MS) return null;
      const speed = averageDisplacement(positions, before.positions) * 1000 / (timeMs - before.timeMs);
      const candidate = canFlag(speed, timeMs, lastFlagMs);
      if (candidate) lastFlagMs = timeMs;
      return { speed, score: movementScore(speed), crossed: speed > MOVEMENT_THRESHOLD, candidate };
    },
  };
}
