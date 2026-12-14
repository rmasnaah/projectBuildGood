export type EventStatus = "pending" | "approved" | "dismissed";
export type EventKind = "possible-activity" | "manual-review";

export type SecurityEvent = {
  id: string;
  kind: EventKind;
  title: string;
  detail: string;
  createdAt: string;
  status: EventStatus;
  approvedAt?: string;
  clipKey?: string;
  /** Incident id of encrypted raw evidence (break-glass), kept 24 hours. */
  evidenceId?: string;
  /** Second-opinion vision check on face-masked frames. Possible activity only, never verification. */
  aiCheck?: AiCheck;
  movementScore?: number;
  detectorRule?: string;
  burstId?: string;
  speed?: number;
  /** Which body region moved fastest, per classifyMovementRegion -- a coarse heuristic, not a trained classifier. */
  region?: "legs" | "arms" | "torso" | "whole-body";
  smsStatus?: "queued" | "failed" | "unknown" | "suppressed";
  smsError?: string;
  smsMessageId?: string;
  smsMode?: "trial" | "standard";
  /** Instant per-burst email (see /api/alerts/movement-email), independent of the AI second check below. */
  emailAlert?: { status: "sent" | "skipped" | "failed"; error?: string };
};

export type CameraStatus = "idle" | "starting" | "monitoring" | "error";

export type DailySummary = {
  date: string;
  totalEvents: number;
  pendingEvents: number;
  approvedEvents: number;
  text: string;
};

export type AiCheck = {
  status: "pending" | "ok" | "timeout" | "error" | "off" | "no-frames";
  signals?: string[];
  objectsInHands?: string[];
  description?: string;
  confidence?: "low" | "medium" | "high";
  model?: string;
  elapsedMs?: number;
  error?: string;
  followUp?: { status: string; error?: string } | null;
  /** Percentage breakdown across the full intrusion label set, for the ranked-rows display.
   * Separate call from the boolean signals above; never changes what triggers SMS/email. */
  labelScores?: { scores: Record<string, number>; description: string; elapsedMs: number };
};
