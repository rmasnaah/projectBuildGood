import { MAX_SAMPLE_GAP_MS, MOVEMENT_THRESHOLD } from "../evaluation/movement";
import type { SmsMode } from "./sms";

export const BURST_WINDOW_MS = 30_000;
export const QUIET_SEPARATION_MS = 1_000;
export const SMS_REPEAT_MS = 300_000;
export const AUTO_ALERT_MESSAGE = "AI Guard: Two movement bursts flagged at the front camera within 30 seconds. Check the property. This is not confirmed forced entry.";
export type Burst = { id: string; occurredAt: number; speed: number; ordinal: 1 | 2 };
export type BurstPair = [Burst, Burst];
export type AutoReceipt = {
  status: "queued" | "failed" | "unknown" | "suppressed";
  burstIds: string[];
  burstTimes?: number[];
  incidentId: string;
  messageId?: string;
  error?: string;
  nextAllowedAt: number;
  recordedAt: number;
  mode?: SmsMode;
};
export type AutoStatus = {
  armed: boolean;
  recipient?: string;
  sender?: string;
  mode?: SmsMode;
  template?: string;
  nextAllowedAt: number;
  latest?: AutoReceipt;
};

/** Count starts of movement bursts, never every crossed frame.
 * Missing/slow frames break quiet observations; they cannot rearm a burst.
 */
export function createBurstTracker(id: () => string = () => crypto.randomUUID()) {
  let ready = true;
  let quietSince: number | null = null;
  let lastTime: number | null = null;
  let first: Burst | null = null;
  const expire = (time: number) => {
    if (first && (time - first.occurredAt > BURST_WINDOW_MS || time < first.occurredAt)) first = null;
    return first;
  };
  return {
    tick: expire,
    update(speed: number | null, time: number): { burst: Burst; pair?: BurstPair } | null {
      if (!Number.isFinite(time)) return null;
      expire(time);
      if (lastTime !== null && time <= lastTime) {
        if (time < lastTime) { first = null; quietSince = null; ready = false; }
        return null;
      }
      const gap = lastTime !== null && time - lastTime > MAX_SAMPLE_GAP_MS;
      lastTime = time;
      if (gap || speed === null || !Number.isFinite(speed)) quietSince = null;
      if (speed === null || !Number.isFinite(speed)) { ready = false; return null; }
      if (speed <= MOVEMENT_THRESHOLD) {
        if (quietSince === null) quietSince = time;
        if (time - quietSince >= QUIET_SEPARATION_MS) ready = true;
        return null;
      }
      // Include quiet time up to the next movement sample, not only up to
      // the preceding below-threshold frame.
      if (quietSince !== null && time - quietSince >= QUIET_SEPARATION_MS) ready = true;
      quietSince = null;
      if (!ready) return null;
      ready = false;
      const burst: Burst = { id: id(), occurredAt: time, speed, ordinal: first ? 2 : 1 };
      if (!first) { first = burst; return { burst }; }
      const pair: BurstPair = [first, burst];
      first = null;
      return { burst, pair };
    },
  };
}
