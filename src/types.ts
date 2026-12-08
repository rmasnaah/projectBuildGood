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
  burstOrdinal?: 1 | 2;
  speed?: number;
  smsStatus?: "queued" | "failed" | "unknown" | "suppressed";
  smsError?: string;
  smsMessageId?: string;
  smsMode?: "trial" | "standard";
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
};
