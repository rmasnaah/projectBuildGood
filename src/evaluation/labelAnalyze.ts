import { labelApi } from "../api";
import { abortError, waitForVideo } from "./analyze";
import { estimateCostUsd, SAMPLE_PRESETS, type ClipLabelRun, type LabelSetId, type LabelWindowResult, type SampleDensity } from "./labels";
import { DEFAULT_MOTION_SKIP_THRESHOLD, frameDiff } from "./motionPrefilter";
import { ensureDecodable, type DecodeStatus } from "./videoDecode";

/** Matches the live second check's cap (masked-frames.ts): plenty of detail for a classifier,
 * well short of resolutions that get tiled into extra, more expensive image tokens. */
const MAX_FRAME_WIDTH = 768;

/** Draws the current video frame to the canvas; returns both the JPEG for upload and the raw
 * pixels for the (free, local) motion pre-filter to diff against the next frame. */
function captureFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): { jpeg: string; imageData: ImageData } {
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.6);
  return { jpeg: dataUrl.slice(dataUrl.indexOf(",") + 1), imageData };
}

/**
 * Samples the attached video in fixed windows and sends each window's frames to the
 * Gemini-backed /api/ai/classify endpoint. Unlike analyzeClip (local-only pose math),
 * this uploads real JPEG frames; callers must gate it on its own explicit consent.
 */
export async function runLabelPass(
  file: File,
  labelSet: LabelSetId,
  density: SampleDensity,
  motionPrefilter: boolean,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
  onStatus?: (status: DecodeStatus) => void,
  onConverted?: (file: File) => void,
): Promise<ClipLabelRun> {
  const { windowSeconds, framesPerWindow } = SAMPLE_PRESETS[density];
  const resolved = await ensureDecodable(file, signal, (status) => onStatus?.(status));
  if (resolved.converted) onConverted?.(resolved.file);
  onStatus?.({ phase: "analyzing", fraction: 0 });
  const url = URL.createObjectURL(resolved.file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const canvas = document.createElement("canvas");
  try {
    const ready = waitForVideo(video, "loadeddata", signal);
    video.src = url;
    video.load();
    await ready;
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0 || duration > 180) {
      throw new Error("Choose a finite video no longer than 3 minutes.");
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot capture video frames.");
    const nativeWidth = video.videoWidth || 320;
    const nativeHeight = video.videoHeight || 240;
    const scale = Math.min(1, MAX_FRAME_WIDTH / nativeWidth);
    canvas.width = Math.round(nativeWidth * scale);
    canvas.height = Math.round(nativeHeight * scale);

    const windowCount = Math.max(1, Math.ceil(duration / windowSeconds));
    const windows: LabelWindowResult[] = [];
    for (let w = 0; w < windowCount; w++) {
      if (signal.aborted) throw abortError("AI label pass cancelled.");
      const start = w * windowSeconds;
      const end = Math.min(duration, start + windowSeconds);
      const sampleCount = Math.max(1, Math.min(framesPerWindow, Math.round((end - start) / windowSeconds * framesPerWindow) || 1));
      const frames: string[] = [];
      let previousImageData: ImageData | null = null;
      let motionScore: number | undefined;
      for (let i = 0; i < sampleCount; i++) {
        const t = start + (end - start) * (i + 0.5) / sampleCount;
        if (Math.abs(video.currentTime - t) > 0.0001) {
          const seeked = waitForVideo(video, "seeked", signal);
          video.currentTime = t;
          await seeked;
        }
        const { jpeg, imageData } = captureFrame(video, canvas, ctx);
        frames.push(jpeg);
        if (motionPrefilter) {
          if (previousImageData) motionScore = Math.max(motionScore ?? 0, frameDiff(previousImageData, imageData));
          previousImageData = imageData;
        }
      }
      if (motionPrefilter && motionScore !== undefined && motionScore < DEFAULT_MOTION_SKIP_THRESHOLD) {
        windows.push({ start, end, frames: frames.length, scores: {}, description: "", model: "", elapsedMs: 0, estCostUsd: 0, status: "skipped", motionScore });
        onProgress((w + 1) / windowCount);
        continue;
      }
      const estCostUsd = estimateCostUsd(frames.length);
      try {
        const outcome = await labelApi.classify({ checkId: crypto.randomUUID(), frames, labelSet });
        windows.push(outcome.status === "ok"
          ? { start, end, frames: frames.length, scores: outcome.scores, description: outcome.description, model: outcome.model, elapsedMs: outcome.elapsedMs, estCostUsd, status: "ok", motionScore }
          : { start, end, frames: frames.length, scores: {}, description: "", model: outcome.model, elapsedMs: outcome.elapsedMs, estCostUsd, status: outcome.status, error: outcome.error, motionScore });
      } catch (err) {
        if (signal.aborted) throw abortError("AI label pass cancelled.");
        windows.push({ start, end, frames: frames.length, scores: {}, description: "", model: "", elapsedMs: 0, estCostUsd, status: "error", error: err instanceof Error ? err.message : "Request failed.", motionScore });
      }
      onProgress((w + 1) / windowCount);
    }
    return { labelSet, density, motionPrefilter, analyzedAt: new Date().toISOString(), windows };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
