import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import { createMovementDetector, jointPositions, MOVEMENT_JOINTS, type PosePoint } from "./movement";
import { EVALUATION_RULE, SAMPLE_FPS, type ClipResult } from "./results";
import { ensureDecodable, type DecodeStatus } from "./videoDecode";

export function abortError(message = "Evaluation cancelled.") { return new DOMException(message, "AbortError"); }

export function waitForVideo(video: HTMLVideoElement, event: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener(event, ready);
      video.removeEventListener("error", fail);
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
    };
    const ready = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error("The browser could not decode this video. Try an MP4 (H.264) or WebM file.")); };
    const abort = () => { cleanup(); reject(abortError()); };
    const timer = setTimeout(() => { cleanup(); reject(new Error("Video decoding timed out. Try a shorter or different video file.")); }, 20_000);
    video.addEventListener(event, ready, { once: true });
    video.addEventListener("error", fail, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Seeks local files at a fixed cadence. No recording, server request, or alert side effects. */
export async function analyzeClip(
  file: File,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
  onStatus?: (status: DecodeStatus) => void,
  onConverted?: (file: File) => void,
): Promise<ClipResult> {
  const resolved = await ensureDecodable(file, signal, (status) => onStatus?.(status));
  if (resolved.converted) onConverted?.(resolved.file);
  onStatus?.({ phase: "analyzing", fraction: 0 });
  const url = URL.createObjectURL(resolved.file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  let model: PoseLandmarker | undefined;
  try {
    const ready = waitForVideo(video, "loadeddata", signal);
    video.src = url;
    video.load();
    await ready;
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0 || duration > 180) {
      throw new Error("Choose a finite video no longer than 3 minutes. Use 10–15 second clips for the initial test set.");
    }
    if (signal.aborted) throw abortError();
    const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm");
    model = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
        delegate: "CPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
    });
    if (signal.aborted) throw abortError();
    const detector = createMovementDetector();
    let trackedSamples = 0;
    let thresholdCrossings = 0;
    const candidateTimes: number[] = [];
    const totalSamples = Math.ceil(duration * SAMPLE_FPS);
    for (let index = 0; index < totalSamples; index++) {
      if (signal.aborted) throw abortError();
      const time = index / SAMPLE_FPS;
      if (Math.abs(video.currentTime - time) > 0.0001) {
        const seeked = waitForVideo(video, "seeked", signal);
        video.currentTime = time;
        await seeked;
      }
      let landmarks: PosePoint[] | undefined;
      try {
        const result = model.detectForVideo(video, time * 1000 + 1);
        try { landmarks = result.landmarks[0]; } finally { result.close(); }
      } catch {
        // A single bad frame (e.g. a degenerate internal crop) must not abort the whole
        // clip and lose every candidate found so far. Treat it as no detection, same as
        // the live monitor's render loop already does for inference failures.
        landmarks = undefined;
      }
      // Diagnostics only: live logic does NOT currently gate its flag on this coverage check.
      const visible = landmarks && MOVEMENT_JOINTS.every((i) =>
        landmarks[i] && (landmarks[i].visibility ?? 0) >= 0.5);
      if (visible) trackedSamples++;
      const active = landmarks ? jointPositions(landmarks) : null;
      const reading = detector.update(active, time * 1000);
      if (reading?.crossed) thresholdCrossings++;
      if (reading?.candidate) candidateTimes.push(time);
      onProgress((index + 1) / totalSamples);
      // Give cancellation and UI updates a turn even on short fast clips.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return {
      rule: EVALUATION_RULE,
      analyzedAt: new Date().toISOString(),
      duration,
      samples: totalSamples,
      trackedSamples,
      coverage: trackedSamples / totalSamples,
      candidateTimes,
      thresholdCrossings,
    };
  } finally {
    model?.close();
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
