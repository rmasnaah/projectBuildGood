import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

/** Mask confidence above which a pixel is treated as "person". Low on purpose: over-erasing is the safe failure. */
export const PERSON_MASK_THRESHOLD = 0.15;
/** Width the room is downsampled to before upscaling. Faces and text are not recoverable at this resolution. */
export const ROOM_PREVIEW_WIDTH = 40;
const SILHOUETTE_RGB = [38, 79, 70] as const;
const POSE_LINKS: [number, number][] = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28]];

/** Writes an opaque silhouette wherever the person-mask confidence exceeds the threshold. */
export function fillSilhouette(confidence: Float32Array, out: Uint8ClampedArray, threshold = PERSON_MASK_THRESHOLD) {
  const [r, g, b] = SILHOUETTE_RGB;
  for (let i = 0, p = 0; i < confidence.length; i++, p += 4) {
    const person = confidence[i] > threshold;
    out[p] = r; out[p + 1] = g; out[p + 2] = b;
    out[p + 3] = person ? 255 : 0;
  }
}

/**
 * Builds the privacy frame entirely in local memory:
 * 1. the room, reduced to a dim, heavily downsampled backdrop (this also covers people the model misses);
 * 2. every detected person's pixels overwritten by a dilated solid silhouette;
 * 3. the stick figure drawn on top.
 * The raw frame is never drawn at full resolution onto this canvas.
 */
export function createPrivacyCompositor(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  const room = document.createElement("canvas");
  const roomCtx = room.getContext("2d")!;
  const mask = document.createElement("canvas");
  const maskCtx = mask.getContext("2d")!;
  let maskImage: ImageData | null = null;

  function drawRoom(video: HTMLVideoElement) {
    room.width = ROOM_PREVIEW_WIDTH;
    room.height = Math.max(1, Math.round(ROOM_PREVIEW_WIDTH * video.videoHeight / video.videoWidth));
    roomCtx.drawImage(video, 0, 0, room.width, room.height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(room, 0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(10, 30, 26, 0.55)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  function drawSilhouette(confidence: Float32Array, width: number, height: number) {
    if (mask.width !== width || mask.height !== height || !maskImage) {
      mask.width = width; mask.height = height;
      maskImage = maskCtx.createImageData(width, height);
    }
    fillSilhouette(confidence, maskImage.data);
    maskCtx.putImageData(maskImage, 0, 0);
    // Dilate by stamping the mask at offsets so edges (hair, hands, loose clothing) are also covered.
    const r = Math.max(4, Math.round(canvas.width * 0.012));
    for (const [dx, dy] of [[0,0],[r,0],[-r,0],[0,r],[0,-r],[r,r],[-r,-r],[r,-r],[-r,r]]) {
      ctx.drawImage(mask, dx, dy, canvas.width, canvas.height);
    }
  }

  function drawStickFigure(landmarks: NormalizedLandmark[]) {
    const visible = (p: NormalizedLandmark) => p.visibility === undefined || p.visibility >= .35;
    ctx.lineWidth = Math.max(2, canvas.width * .004);
    ctx.strokeStyle = "#c9e486";
    for (const [a, b] of POSE_LINKS) {
      const first = landmarks[a], second = landmarks[b];
      if (!first || !second || !visible(first) || !visible(second)) continue;
      ctx.beginPath(); ctx.moveTo(first.x * canvas.width, first.y * canvas.height); ctx.lineTo(second.x * canvas.width, second.y * canvas.height); ctx.stroke();
    }
    ctx.fillStyle = "#e5f4b5";
    for (const point of landmarks) {
      if (!visible(point)) continue;
      ctx.beginPath(); ctx.arc(point.x * canvas.width, point.y * canvas.height, Math.max(2, canvas.width * .006), 0, Math.PI * 2); ctx.fill();
    }
  }

  return {
    /** Call once per frame. Pass null pose data when inference failed; the room backdrop is still drawn. */
    draw(video: HTMLVideoElement, masks: { confidence: Float32Array; width: number; height: number }[], poses: NormalizedLandmark[][]) {
      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      }
      drawRoom(video);
      for (const m of masks) drawSilhouette(m.confidence, m.width, m.height);
      for (const pose of poses) drawStickFigure(pose);
    },
    clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); },
  };
}
