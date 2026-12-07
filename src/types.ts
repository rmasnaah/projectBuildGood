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
