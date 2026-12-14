/**
 * Cheap, local, zero-cost motion check used to skip calling Gemini for a window where nothing
 * visibly changed between its own sampled frames (an empty, static scene).
 *
 * Calibrated by capturing real frames from an actual CCTV clip (containing a confirmed kick) in
 * this exact browser pipeline and comparing candidate metrics directly, rather than guessing:
 * a *mean* per-pixel luma difference across the sampled pixels was useless here — a kick only
 * moves a small part of a wide, mostly-static frame, so averaging over the whole sampled set
 * diluted it down to the same range as camera sensor noise (quiet moments: 0.1-1.2; the kick
 * window: 0.62 — indistinguishable). The *max* single-pixel-sample difference separated them far
 * better (quiet moments: as low as 14; every window with real activity, including the kick: 33+).
 * The default sits just below that observed noise floor, with real margin against a quiet scene,
 * but this is one real clip's calibration, not a universal constant — a very different camera's
 * noise floor could differ. Missing a real flag to save a fraction of a cent is the wrong trade,
 * so when in doubt, this errs toward sending the window rather than skipping it.
 */
export const DEFAULT_MOTION_SKIP_THRESHOLD = 20;

/** Per-pixel luma at a sparse, pixel-aligned stride (not a raw byte stride across RGBA: that
 * cycles through R/G/B/A at different offsets each sample, and the constant-255 alpha byte it
 * hits one sample in four contributes zero difference — an earlier version of this file had
 * exactly that bug, and it made a real kick score as indistinguishable from an empty room). */
function sampleLuma(imageData: ImageData): Float64Array {
  const { data } = imageData;
  const pixelStride = 10; // every 10th pixel, aligned to whole RGBA pixels (4 bytes each)
  const out = new Float64Array(Math.ceil(data.length / 4 / pixelStride));
  let j = 0;
  for (let i = 0; i < data.length; i += 4 * pixelStride) {
    out[j++] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return out;
}

/** Largest single sampled-pixel luma change between two frames, 0-255 scale. */
export function frameDiff(a: ImageData, b: ImageData): number {
  const sa = sampleLuma(a);
  const sb = sampleLuma(b);
  const n = Math.min(sa.length, sb.length);
  let max = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(sa[i] - sb[i]);
    if (d > max) max = d;
  }
  return max;
}
