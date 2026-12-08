/**
 * Decides which raw segments are kept. Event-only by design:
 * - completed raw segments sit in a short in-memory ring (pre-event window) and are dropped as they age out;
 * - only when a flag fires are the ring's segments, and the segments recorded until the post-event window closes,
 *   handed back for encryption and storage;
 * - with no flag, nothing raw is ever returned for storage.
 */
export const RAW_PRE_EVENT_MS = 120_000;
export const RAW_POST_EVENT_MS = 120_000;
/** Encrypted raw evidence is deleted this long after it was recorded. */
export const RAW_RETENTION_MS = 24 * 60 * 60 * 1000;

export type RawSegment<T> = { startedAt: number; endedAt: number; data: T };
export type PersistOrder<T> = { incidentId: string; segments: RawSegment<T>[] };

export function createEvidenceBuffer<T>({ preEventMs = RAW_PRE_EVENT_MS, postEventMs = RAW_POST_EVENT_MS } = {}) {
  let ring: RawSegment<T>[] = [];
  let active: { incidentId: string; until: number } | null = null;

  return {
    /** A raw segment finished recording. Returns it for storage only while an incident is open. */
    addSegment(segment: RawSegment<T>, now: number): PersistOrder<T> | null {
      if (active && segment.startedAt <= active.until) return { incidentId: active.incidentId, segments: [segment] };
      if (active && now > active.until) active = null;
      ring.push(segment);
      ring = ring.filter((s) => s.endedAt > now - preEventMs);
      return null;
    },
    /** A flag fired. Opens (or extends) an incident and releases the pre-event ring for storage. */
    flag(now: number, newIncidentId: () => string): PersistOrder<T> {
      if (active && now <= active.until) {
        active.until = now + postEventMs;
        return { incidentId: active.incidentId, segments: [] };
      }
      active = { incidentId: newIncidentId(), until: now + postEventMs };
      const segments = ring.filter((s) => s.endedAt > now - preEventMs);
      ring = [];
      return { incidentId: active.incidentId, segments };
    },
    /** Monitoring stopped: drop the ring and close any incident. */
    clear() { ring = []; active = null; },
    get incidentId() { return active?.incidentId ?? null; },
  };
}

export function isRawExpired(recordedAt: number, now: number) {
  return now - recordedAt >= RAW_RETENTION_MS;
}
