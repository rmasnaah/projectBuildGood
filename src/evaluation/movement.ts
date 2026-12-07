/** Shared timestamp-aware rule for live monitoring and offline evaluation. */
export const MOVEMENT_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24] as const;
// Normalized image-coordinate units/second. Equivalent to 0.07 at 15 fps,
// not a physical speed or a validated security threshold.
export const MOVEMENT_THRESHOLD = 1.05;
export const CANDIDATE_COOLDOWN_MS = 90_000;
export const MAX_SAMPLE_GAP_MS = 250;
export const MOVEMENT_RULE = "pose-speed-1.05-gap250ms-cooldown90s-v2";

export type PosePoint = { x: number; y: number; visibility?: number };
export type JointPositions = number[][];

export function jointPositions(landmarks: PosePoint[]): JointPositions | null {
  if (landmarks.length < 25) return null;
  const active = MOVEMENT_JOINTS.map((index) => [landmarks[index].x, landmarks[index].y]);
  return active.every((point) => point.every(Number.isFinite)) ? active : null;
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
