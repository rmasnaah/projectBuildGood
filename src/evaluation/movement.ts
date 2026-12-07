/** Keep this formula identical for live monitoring and offline evaluation. */
export const MOVEMENT_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24] as const;
export const MOVEMENT_THRESHOLD = 0.07;
export const CANDIDATE_COOLDOWN_MS = 90_000;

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

export function movementScore(displacement: number): number {
  return Math.min(0.97, displacement * 5.2);
}

export function canFlag(displacement: number, nowMs: number, lastFlagMs: number): boolean {
  return displacement > MOVEMENT_THRESHOLD && nowMs - lastFlagMs > CANDIDATE_COOLDOWN_MS;
}
