import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

/** Same joint pairs as privacy/composite.ts's stick figure, duplicated here (not imported) since
 * this draws over the real, unmasked frame — a deliberately different, demo-only code path from
 * the app's actual privacy-preserving live view. */
const POSE_LINKS: [number, number][] = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28]];

const visible = (p: NormalizedLandmark) => p.visibility === undefined || p.visibility >= 0.35;

export function drawSkeleton(ctx: CanvasRenderingContext2D, landmarks: NormalizedLandmark[], width: number, height: number) {
  ctx.lineWidth = Math.max(2, width * 0.004);
  ctx.strokeStyle = "#5ee6c4";
  for (const [a, b] of POSE_LINKS) {
    const first = landmarks[a], second = landmarks[b];
    if (!first || !second || !visible(first) || !visible(second)) continue;
    ctx.beginPath(); ctx.moveTo(first.x * width, first.y * height); ctx.lineTo(second.x * width, second.y * height); ctx.stroke();
  }
  ctx.fillStyle = "#baf7e4";
  for (const point of landmarks) {
    if (!visible(point)) continue;
    ctx.beginPath(); ctx.arc(point.x * width, point.y * height, Math.max(2, width * 0.006), 0, Math.PI * 2); ctx.fill();
  }
}

export type Box = { x: number; y: number; w: number; h: number };

/** Bounding box over every visible landmark, padded a bit, in pixel space. */
export function poseBoundingBox(landmarks: NormalizedLandmark[], width: number, height: number): Box | null {
  const points = landmarks.filter(visible);
  if (!points.length) return null;
  const xs = points.map((p) => p.x * width), ys = points.map((p) => p.y * height);
  const pad = Math.max(10, width * 0.03);
  const x0 = Math.max(0, Math.min(...xs) - pad), y0 = Math.max(0, Math.min(...ys) - pad * 1.6);
  const x1 = Math.min(width, Math.max(...xs) + pad), y1 = Math.min(height, Math.max(...ys) + pad);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function drawBoxLabel(ctx: CanvasRenderingContext2D, box: Box, label: string) {
  ctx.lineWidth = Math.max(2, box.w * 0.01);
  ctx.strokeStyle = "#5ee6c4";
  ctx.strokeRect(box.x, box.y, box.w, box.h);
  ctx.font = `${Math.max(12, Math.round(box.w * 0.045))}px monospace`;
  const textWidth = ctx.measureText(label).width;
  const tagHeight = Math.max(18, box.w * 0.07);
  ctx.fillStyle = "#5ee6c4";
  ctx.fillRect(box.x, Math.max(0, box.y - tagHeight), textWidth + 12, tagHeight);
  ctx.fillStyle = "#0b1f1b";
  ctx.fillText(label, box.x + 6, Math.max(tagHeight - 5, box.y - 5));
}
