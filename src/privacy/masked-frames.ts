import { headBoxes, type PosePoint } from "./face-mask";

/**
 * Keeps the last few face-masked JPEG frames in memory (never stored) so a flag can send them
 * to the second check at once. A frame is captured only when every detected person's head was located;
 * otherwise it is skipped, so an unmasked face is never queued.
 */
export function createMaskedFrameRing({ maxFrames = 6, intervalMs = 500, maxWidth = 768 } = {}) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  let frames: { at: number; jpeg: string }[] = [];
  let last = -Infinity;
  return {
    capture(video: HTMLVideoElement, poses: PosePoint[][], now: number) {
      if (now - last < intervalMs || !video.videoWidth) return;
      const boxes = headBoxes(poses, video.videoWidth, video.videoHeight);
      if (!boxes) return;
      last = now;
      const scale = Math.min(1, maxWidth / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#000";
      for (const b of boxes) ctx.fillRect(b.x * scale, b.y * scale, b.w * scale, b.h * scale);
      const jpeg = canvas.toDataURL("image/jpeg", 0.75).split(",")[1] ?? "";
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      frames = [...frames, { at: now, jpeg }].slice(-maxFrames);
    },
    /** The most recent frames, oldest first. */
    take(maxAgeMs = 4_000, now = performance.now()) {
      return frames.filter((f) => now - f.at <= maxAgeMs).map((f) => f.jpeg);
    },
    clear() { frames = []; last = -Infinity; },
  };
}
