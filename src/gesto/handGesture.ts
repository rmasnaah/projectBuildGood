import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";

export type Landmark = { x: number; y: number; z: number };

const VISION_WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm";
const MODEL_ASSET_PATH = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

export async function loadHandLandmarker(): Promise<HandLandmarker> {
  const vision = await FilesetResolver.forVisionTasks(VISION_WASM);
  try {
    return await HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_ASSET_PATH, delegate: "GPU" },
      runningMode: "VIDEO",
      numHands: 1,
    });
  } catch {
    return await HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_ASSET_PATH, delegate: "CPU" },
      runningMode: "VIDEO",
      numHands: 1,
    });
  }
}

/** Re-centers on the wrist and scales by the wrist-to-middle-finger-MCP
 * distance, so the template is invariant to hand position and distance from
 * the camera. Returns a flat [x0,y0,z0, x1,y1,z1, ...] array of 63 numbers. */
export function normalizeLandmarks(landmarks: Landmark[]): number[] {
  const wrist = landmarks[0];
  const scaleRef = landmarks[9];
  const scale = Math.hypot(scaleRef.x - wrist.x, scaleRef.y - wrist.y, scaleRef.z - wrist.z) || 1;
  return landmarks.flatMap((point) => [
    (point.x - wrist.x) / scale,
    (point.y - wrist.y) / scale,
    (point.z - wrist.z) / scale,
  ]);
}

/** True when the hand is comfortably inside the frame and large enough to
 * read reliably -- not clipped at an edge, not tiny and far from the camera. */
export function isWellFramed(landmarks: Landmark[], margin = 0.08, minSize = 0.22): boolean {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of landmarks) {
    if (point.x < margin || point.x > 1 - margin || point.y < margin || point.y > 1 - margin) return false;
    minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y); maxY = Math.max(maxY, point.y);
  }
  return (maxX - minX) >= minSize || (maxY - minY) >= minSize;
}

export function averageTemplates(samples: number[][]): number[] {
  const length = samples[0].length;
  const sum = new Array(length).fill(0);
  for (const sample of samples) for (let i = 0; i < length; i += 1) sum[i] += sample[i];
  return sum.map((value) => value / samples.length);
}

/** Lower is a closer match. Used by the kiosk against a donor's stored
 * template; kept alongside normalizeLandmarks so both sides of the match
 * always agree on the same feature representation. */
export function templateDistance(a: number[], b: number[]): number {
  let total = 0;
  for (let i = 0; i < a.length; i += 1) total += (a[i] - b[i]) ** 2;
  return Math.sqrt(total);
}

// MediaPipe's standard 21-point hand topology.
const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/** Draws only the hand skeleton on a blank canvas -- the raw camera image is
 * never drawn, at any resolution, so no recognizable picture of the person
 * is ever rendered, captured, or could be screen-recorded. */
export function drawHandSkeleton(canvas: HTMLCanvasElement, landmarks: Landmark[] | null) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#040d0b";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!landmarks) return;
  ctx.lineWidth = Math.max(2, canvas.width * .006);
  ctx.strokeStyle = "#c9e486";
  for (const [a, b] of HAND_CONNECTIONS) {
    const first = landmarks[a], second = landmarks[b];
    if (!first || !second) continue;
    ctx.beginPath();
    ctx.moveTo(first.x * canvas.width, first.y * canvas.height);
    ctx.lineTo(second.x * canvas.width, second.y * canvas.height);
    ctx.stroke();
  }
  ctx.fillStyle = "#e5f4b5";
  for (const point of landmarks) {
    ctx.beginPath();
    ctx.arc(point.x * canvas.width, point.y * canvas.height, Math.max(2.5, canvas.width * .008), 0, Math.PI * 2);
    ctx.fill();
  }
}
