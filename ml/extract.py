"""Extracts 17-point COCO pose keypoints for a video window, tracked by identity
(YOLOv8-pose + ByteTrack) so the same person's joints can be compared across
frames. Raw per-frame, per-track keypoints are kept (not just a motion scalar)
so richer features can be computed/iterated on without re-running inference."""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np
from ultralytics import YOLO

# COCO-17 order, as returned by YOLOv8-pose.
KEYPOINT_NAMES = [
    "nose", "left_eye", "right_eye", "left_ear", "right_ear",
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
    "left_knee", "right_knee", "left_ankle", "right_ankle",
]
KP = {name: i for i, name in enumerate(KEYPOINT_NAMES)}
CONF_THRESHOLD = 0.3


@dataclass
class PersonPose:
    xy: np.ndarray  # (17, 2) pixel coords
    conf: np.ndarray  # (17,)
    bbox_diag: float
    bbox_h: float
    center: tuple[float, float]  # bbox center, more robust than any single keypoint

    def valid(self, *names: str) -> bool:
        return all(self.conf[KP[n]] >= CONF_THRESHOLD for n in names)

    def pt(self, name: str) -> np.ndarray:
        return self.xy[KP[name]]


@dataclass
class TrackedFrame:
    sample_index: int
    time_s: float
    people: dict[int, PersonPose]


@dataclass
class WindowResult:
    label: str
    frames: list[TrackedFrame] = field(default_factory=list)


def read_window_frames(video_path: str, start_frame: int, end_frame: int, stride: int) -> list[np.ndarray]:
    cap = cv2.VideoCapture(video_path)
    try:
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        start_frame = max(0, min(start_frame, total - 1))
        end_frame = max(start_frame, min(end_frame, total - 1))
        cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)
        frames = []
        idx = start_frame
        while idx <= end_frame:
            ok, frame = cap.read()
            if not ok:
                break
            if (idx - start_frame) % stride == 0:
                frames.append(frame)
            idx += 1
        return frames
    finally:
        cap.release()


def track_window(frames: list[np.ndarray], model: YOLO, fps_effective: float, label: str) -> WindowResult:
    """Runs pose tracking frame-by-frame; persist=True keeps ByteTrack identities
    alive across calls within this window (a fresh `model` per window resets them)."""
    result = WindowResult(label=label)
    for sample_index, frame in enumerate(frames):
        pred = model.track(frame, persist=True, tracker="bytetrack.yaml", verbose=False)[0]
        people: dict[int, PersonPose] = {}
        if pred.boxes is not None and pred.boxes.id is not None and pred.keypoints is not None:
            ids = pred.boxes.id.int().tolist()
            xywh = pred.boxes.xywh.cpu().numpy()
            kp_xy = pred.keypoints.xy.cpu().numpy()
            kp_conf = (
                pred.keypoints.conf.cpu().numpy()
                if pred.keypoints.conf is not None
                else np.ones(kp_xy.shape[:2])
            )
            for i, track_id in enumerate(ids):
                bbox_diag = float(np.hypot(xywh[i, 2], xywh[i, 3])) or 1.0
                people[track_id] = PersonPose(
                    xy=kp_xy[i],
                    conf=kp_conf[i],
                    bbox_diag=bbox_diag,
                    bbox_h=float(xywh[i, 3]) or 1.0,
                    center=(float(xywh[i, 0]), float(xywh[i, 1])),
                )
        result.frames.append(TrackedFrame(sample_index=sample_index, time_s=sample_index / fps_effective, people=people))
    return result


def extract_window(
    video_path: str, start_frame: int, end_frame: int, native_fps: float,
    model: YOLO, label: str, target_fps: float = 6.0,
) -> WindowResult:
    stride = max(1, round(native_fps / target_fps))
    frames = read_window_frames(video_path, start_frame, end_frame, stride)
    return track_window(frames, model, native_fps / stride, label)
