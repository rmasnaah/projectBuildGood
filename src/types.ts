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
};

export type CameraStatus = "idle" | "starting" | "monitoring" | "error";

export type DailySummary = {
  date: string;
  totalEvents: number;
  pendingEvents: number;
  approvedEvents: number;
  text: string;
};
