import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";
import { abortError, waitForVideo } from "./analyze";

// @ffmpeg/ffmpeg's default worker is `type: "module"`, which needs the ESM core build
// (dynamic `import()`), not the UMD build (`importScripts`, classic-worker only).
const FFMPEG_CORE_BASE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";

const EXTENSION_MIME: Record<string, string> = {
  mov: "video/quicktime", qt: "video/quicktime",
  mp4: "video/mp4", m4v: "video/mp4",
  webm: "video/webm", avi: "video/x-msvideo", mkv: "video/x-matroska",
};

function guessMimeType(file: File): string {
  if (file.type) return file.type;
  const ext = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase();
  return (ext && EXTENSION_MIME[ext]) || "video/mp4";
}

/**
 * A synchronous, playback-free check: some containers (quicktime .mov, in this browser, no
 * matter the codec inside) report zero confidence here. For those, skip straight to conversion
 * instead of loading/seeking/drawing the file — doing that was observed to crash this browser's
 * renderer outright for a real HEVC .mov file, not just fail gracefully like a normal decode
 * error. This only screens out containers the browser already claims it cannot play; anything
 * it claims "maybe" or "probably" about still goes through the real pixel-level probe below.
 */
function containerLikelyUnsupported(file: File): boolean {
  const probe = document.createElement("video");
  return probe.canPlayType(guessMimeType(file)) === "";
}

async function loadProbeVideo(file: File, signal: AbortSignal): Promise<{ video: HTMLVideoElement; cleanup: () => void }> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const ready = waitForVideo(video, "loadeddata", signal);
  video.src = url;
  video.load();
  await ready;
  return {
    video,
    cleanup: () => { video.pause(); video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); },
  };
}

/** True when the sampled pixels are all within a few brightness levels of each other: a flat
 * decode failure (e.g. a codec this browser can't decode, rendered as solid black), not a real
 * picture. Real camera footage, even very dark or noisy IR footage, has far more variance. */
function frameLooksBlank(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const { data } = ctx.getImageData(0, 0, width, height);
  let min = 255, max = 0;
  for (let i = 0; i < data.length; i += 41) {
    const value = data[i];
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return max - min < 4;
}

/** Draws frames near the start, middle, and end of the clip; true if any one of them has real
 * image content. Only reports "not decodable" when every checkpoint comes back flat. */
async function probeDecodable(video: HTMLVideoElement, signal: AbortSignal): Promise<boolean> {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth || 64;
  canvas.height = video.videoHeight || 64;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  const duration = video.duration;
  const checkpoints = [0.1, 0.5, 0.9].map((f) => duration * f).filter((t) => Number.isFinite(t) && t >= 0);
  for (const time of checkpoints) {
    if (signal.aborted) throw abortError();
    if (Math.abs(video.currentTime - time) > 0.0001) {
      const seeked = waitForVideo(video, "seeked", signal);
      video.currentTime = time;
      await seeked;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (!frameLooksBlank(ctx, canvas.width, canvas.height)) return true;
  }
  return false;
}

let ffmpegSingleton: FFmpeg | null = null;
async function getFFmpeg(signal: AbortSignal): Promise<FFmpeg> {
  if (ffmpegSingleton) return ffmpegSingleton;
  const instance = new FFmpeg();
  await instance.load({
    coreURL: await toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.js`, "text/javascript"),
    wasmURL: await toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.wasm`, "application/wasm"),
  }, { signal });
  ffmpegSingleton = instance;
  return instance;
}

/**
 * Transcodes to a widely-supported H.264 MP4 entirely in this browser (ffmpeg.wasm): the
 * original file never leaves it. Downscaled and reduced to 20fps since this is for detection,
 * not viewing. Can take anywhere from several seconds to a couple of minutes depending on clip
 * length and this device's CPU — there is no server or GPU acceleration backing this.
 */
async function transcodeToH264(file: File, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<File> {
  const ffmpeg = await getFFmpeg(signal);
  const onFfmpegProgress = ({ progress }: { progress: number }) => onProgress(Math.max(0, Math.min(1, progress)));
  ffmpeg.on("progress", onFfmpegProgress);
  const inputName = "input" + (/\.[^./]+$/.exec(file.name)?.[0] ?? ".mov");
  try {
    await ffmpeg.writeFile(inputName, await fetchFile(file), { signal });
    const code = await ffmpeg.exec([
      "-i", inputName,
      "-vf", "scale='min(640,iw)':-2,fps=20",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
      "-an",
      "output.mp4",
    ], -1, { signal });
    if (code !== 0) throw new Error("Automatic video conversion failed.");
    const data = await ffmpeg.readFile("output.mp4", "binary", { signal });
    return new File([new Uint8Array(data as Uint8Array)], file.name.replace(/\.[^./]+$/, "") + "-converted.mp4", { type: "video/mp4" });
  } finally {
    ffmpeg.off("progress", onFfmpegProgress);
    await ffmpeg.deleteFile(inputName).catch(() => undefined);
    await ffmpeg.deleteFile("output.mp4").catch(() => undefined);
  }
}

export type DecodeStatus = { phase: "checking" | "converting" | "analyzing"; fraction: number };

/**
 * Makes sure `file` is actually decodable in this browser before analysis runs. Some browsers
 * (this one included, for HEVC: the earlier CCTV test's whole-run "0 detections, 0 flags" result
 * turned out to be caused by this, not by the detector) silently render an undecodable codec as
 * flat black frames — so without this check, a clip the detector never truly saw would look
 * identical to a clip that was reviewed and found clean. If the initial frames look blank, this
 * transcodes to H.264 automatically (in-browser; nothing is uploaded) and verifies the result
 * before handing it back. Throws clearly if the clip still can't be read afterward.
 */
export async function ensureDecodable(
  file: File, signal: AbortSignal, onStatus: (status: DecodeStatus) => void,
): Promise<{ file: File; converted: boolean }> {
  onStatus({ phase: "checking", fraction: 0 });
  let decodable = false;
  if (!containerLikelyUnsupported(file)) {
    const probe = await loadProbeVideo(file, signal);
    try { decodable = await probeDecodable(probe.video, signal); }
    finally { probe.cleanup(); }
  }
  if (decodable) return { file, converted: false };

  const converted = await transcodeToH264(file, signal, (fraction) => onStatus({ phase: "converting", fraction }));

  onStatus({ phase: "checking", fraction: 1 });
  const verify = await loadProbeVideo(converted, signal);
  let stillBlank: boolean;
  try { stillBlank = !(await probeDecodable(verify.video, signal)); }
  finally { verify.cleanup(); }
  if (stillBlank) {
    throw new Error("This video could not be decoded in this browser, even after automatic conversion to H.264. Try re-exporting it (for example, as H.264 MP4) before uploading.");
  }
  return { file: converted, converted: true };
}
