"""Second-pass exploration: richer per-frame features (proximity/closing speed
between tracked people, raised-arm / crouch / torso-lean posture cues, jerk),
aligned to annotated anomaly onset, aimed at the categories (shooting, arson)
where plain joint speed showed no precursor.

Raw tracked keypoints are cached per (video, window) to disk, so re-running
with different feature formulas doesn't re-run pose inference.

Usage: ml/.venv/bin/python ml/explore.py [--clips-per-category N] [--target-fps F] [--no-cache]
"""
from __future__ import annotations

import argparse
import pickle
import sys
import time
from pathlib import Path

import cv2
import pandas as pd
from ultralytics import YOLO

from dataset import load_annotations, pick_sample, pick_normal_sample, resolve_video_path
from extract import extract_window, WindowResult
from features import compute_features

PRE_EVENT_SECONDS = 5
BASELINE_SECONDS = 5
MAX_EVENT_SECONDS = 8
NORMAL_WINDOW_SECONDS = 5

OUTPUT_DIR = Path(__file__).parent / "output"
CACHE_DIR = OUTPUT_DIR / "raw_cache"


def native_fps(video_path: str) -> float:
    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    cap.release()
    return fps


def cached_extract(
    video_path: str, start_frame: int, end_frame: int, fps: float,
    model: YOLO, label: str, target_fps: float, use_cache: bool,
) -> tuple[WindowResult, float]:
    key = f"{Path(video_path).stem}__{label}__{int(start_frame)}_{int(end_frame)}_{target_fps}"
    cache_path = CACHE_DIR / f"{key}.pkl"
    if use_cache and cache_path.exists():
        with open(cache_path, "rb") as fh:
            window, fps_effective = pickle.load(fh)
        return window, fps_effective
    window = extract_window(video_path, start_frame, end_frame, fps, model, label, target_fps)
    stride = max(1, round(fps / target_fps))
    fps_effective = fps / stride
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    with open(cache_path, "wb") as fh:
        pickle.dump((window, fps_effective), fh)
    return window, fps_effective


def rows_from_window(
    video: str, category: str, window: WindowResult, fps_effective: float,
    window_start_frame: float, anchor_frame: float, native_fps_: float,
) -> list[dict]:
    offset_s = (window_start_frame - anchor_frame) / native_fps_
    feats = compute_features(window, fps_effective)
    rows = []
    for frame, feat in zip(window.frames, feats):
        rows.append({
            "video": video,
            "category": category,
            "window": window.label,
            "time_s": frame.time_s,
            "aligned_time_s": offset_s + frame.time_s,
            **feat,
        })
    return rows


def process_anomaly_clip(ann, model: YOLO, target_fps: float, use_cache: bool) -> list[dict]:
    path = resolve_video_path(ann.video_name, ann.category)
    fps = native_fps(str(path))
    event_start, event_end = ann.first_interval()
    event_end = min(event_end, event_start + MAX_EVENT_SECONDS * fps)

    pre_start = max(0, event_start - PRE_EVENT_SECONDS * fps)
    baseline_end = max(0, pre_start - 1)
    baseline_start = max(0, baseline_end - BASELINE_SECONDS * fps)

    rows = []
    print(f"  {ann.video_name} ({ann.category}): event @ frame {event_start}-{int(event_end)}, fps={fps:.1f}")
    if baseline_end - baseline_start > fps:
        w, fe = cached_extract(str(path), int(baseline_start), int(baseline_end), fps, model, "baseline", target_fps, use_cache)
        rows += rows_from_window(ann.video_name, ann.category, w, fe, baseline_start, event_start, fps)
    w, fe = cached_extract(str(path), int(pre_start), event_start, fps, model, "pre_event", target_fps, use_cache)
    rows += rows_from_window(ann.video_name, ann.category, w, fe, pre_start, event_start, fps)
    w, fe = cached_extract(str(path), event_start, int(event_end), fps, model, "event", target_fps, use_cache)
    rows += rows_from_window(ann.video_name, ann.category, w, fe, event_start, event_start, fps)
    return rows


def process_normal_clip(ann, model: YOLO, target_fps: float, use_cache: bool) -> list[dict]:
    path = resolve_video_path(ann.video_name, ann.category)
    fps = native_fps(str(path))
    cap = cv2.VideoCapture(str(path))
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()

    rows = []
    print(f"  {ann.video_name} (Normal): {total} frames, fps={fps:.1f}")
    span = NORMAL_WINDOW_SECONDS * fps
    for frac in (0.1, 0.5, 0.85):
        start = max(0, min(total - span, frac * total))
        w, fe = cached_extract(str(path), int(start), int(start + span), fps, model, "normal", target_fps, use_cache)
        rows += rows_from_window(ann.video_name, ann.category, w, fe, start, start, fps)
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--clips-per-category", type=int, default=6)
    parser.add_argument("--normal-clips", type=int, default=6)
    parser.add_argument("--target-fps", type=float, default=6.0)
    parser.add_argument("--no-cache", action="store_true")
    args = parser.parse_args()
    use_cache = not args.no_cache

    OUTPUT_DIR.mkdir(exist_ok=True)
    annotations = load_annotations()
    model = YOLO(str(Path(__file__).parent / "yolov8n-pose.pt"))

    all_rows: list[dict] = []
    for category in (
        "Arson", "Shooting", "Vandalism", "Fighting",
        "Abuse", "Arrest", "Assault", "Robbery", "Shoplifting", "Stealing", "Burglary", "Explosion",
    ):
        clips = pick_sample(annotations, category, args.clips_per_category)
        print(f"{category}: {len(clips)} clips")
        for ann in clips:
            t0 = time.time()
            all_rows += process_anomaly_clip(ann, model, args.target_fps, use_cache)
            print(f"    done in {time.time() - t0:.1f}s")

    normal_clips = pick_normal_sample(annotations, args.normal_clips)
    print(f"Normal: {len(normal_clips)} clips")
    for ann in normal_clips:
        t0 = time.time()
        all_rows += process_normal_clip(ann, model, args.target_fps, use_cache)
        print(f"    done in {time.time() - t0:.1f}s")

    df = pd.DataFrame(all_rows)
    csv_path = OUTPUT_DIR / "motion_features.csv"
    df.to_csv(csv_path, index=False)
    print(f"\nWrote {len(df)} rows to {csv_path}")

    feature_cols = ["mean_speed", "max_speed", "jerk", "min_pair_dist", "closing_speed",
                     "max_wrist_raise", "min_crouch_ratio", "max_torso_lean", "n_people"]
    summary = df.groupby(["category", "window"])[feature_cols].mean().round(4)
    print("\n=== Summary (baseline vs pre_event vs event, by category) ===")
    print(summary.to_string())
    summary.to_csv(OUTPUT_DIR / "summary.csv")


if __name__ == "__main__":
    sys.exit(main())
