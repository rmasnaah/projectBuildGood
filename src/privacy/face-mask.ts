/**
 * Head boxes for frames sent to a cloud vision model: faces are blacked out, hands, carried objects
 * and body movement stay visible. If any detected person's head cannot be located, the frame must not be sent.
 * Limitation: a person the pose model does not detect at all is not masked.
 */
export type PosePoint = { x: number; y: number; visibility?: number };
export type Box = { x: number; y: number; w: number; h: number };

const FACE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]; // nose, eyes, ears, mouth
const L_SHOULDER = 11, R_SHOULDER = 12;
const MIN_VISIBILITY = 0.3;
/** Box side as a multiple of the face-point spread. Generous on purpose: over-masking is the safe failure. */
const FACE_SCALE = 2.4;

const seen = (p?: PosePoint) => !!p && (p.visibility === undefined || p.visibility >= MIN_VISIBILITY);

/** Pixel box covering one person's head, or null when the head cannot be located. */
export function headBox(pose: PosePoint[], width: number, height: number): Box | null {
  const px = (p: PosePoint) => ({ x: p.x * width, y: p.y * height });
  const ls = pose[L_SHOULDER], rs = pose[R_SHOULDER];
  const shoulderWidth = seen(ls) && seen(rs) ? Math.hypot((ls.x - rs.x) * width, (ls.y - rs.y) * height) : 0;
  const face = FACE.map((i) => pose[i]).filter(seen).map(px);
  let cx: number, cy: number, side: number;
  if (face.length >= 2) {
    const xs = face.map((p) => p.x), ys = face.map((p) => p.y);
    const spread = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    cx = (Math.max(...xs) + Math.min(...xs)) / 2;
    cy = (Math.max(...ys) + Math.min(...ys)) / 2 - spread * 0.2; // include the top of the head
    side = Math.max(spread * FACE_SCALE, shoulderWidth * 0.8, width * 0.04);
  } else if (shoulderWidth > 0) {
    // Face not visible (turned away, hood, dark): estimate the head from the shoulders.
    const a = px(ls), b = px(rs);
    cx = (a.x + b.x) / 2;
    cy = (a.y + b.y) / 2 - shoulderWidth * 0.75;
    side = shoulderWidth * 1.3;
  } else return null;
  const x = Math.max(0, cx - side / 2), y = Math.max(0, cy - side / 2);
  return { x, y, w: Math.min(width, cx + side / 2) - x, h: Math.min(height, cy + side / 2) - y };
}

/** Boxes for every detected person, or null if any head cannot be located (frame must not be sent). */
export function headBoxes(poses: PosePoint[][], width: number, height: number): Box[] | null {
  if (!poses.length) return null;
  const boxes = poses.map((p) => headBox(p, width, height));
  return boxes.every((b): b is Box => b !== null) ? boxes : null;
}
