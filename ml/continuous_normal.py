"""Extracts CONTINUOUS footage per normal clip (one window per clip, capped at
90s, instead of three independent 5s snippets) so trailing-trend features only
cold-start once per clip - matching how a live system would actually run - then
scores it with the already-trained precursor model to get a trustworthy
false-alarm-rate estimate (the snippet-based one in threshold_analysis.py was
flagged as unreliable for exactly this reason).

Usage: ml/.venv/bin/python ml/continuous_normal.py
"""
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from ultralytics import YOLO

from dataset import load_annotations, pick_normal_sample, resolve_video_path
from explore import cached_extract, native_fps, rows_from_window, OUTPUT_DIR
from trend_features import add_trend_features

CAP_SECONDS = 90
TARGET_FPS = 6.0


def extract_all(n_clips: int) -> pd.DataFrame:
    annotations = load_annotations()
    clips = pick_normal_sample(annotations, n_clips)
    model = YOLO(str(Path(__file__).parent / "yolov8n-pose.pt"))

    all_rows = []
    for ann in clips:
        path = resolve_video_path(ann.video_name, "Normal")
        fps = native_fps(str(path))
        import cv2
        cap = cv2.VideoCapture(str(path))
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        cap.release()
        end_frame = min(total - 1, int(CAP_SECONDS * fps))
        print(f"  {ann.video_name}: {end_frame / fps:.1f}s continuous")
        w, fe = cached_extract(str(path), 0, end_frame, fps, model, "normal_long", TARGET_FPS, use_cache=True)
        all_rows += rows_from_window(ann.video_name, "Normal", w, fe, 0, 0, fps)
    return pd.DataFrame(all_rows)


def false_alarm_episodes(df: pd.DataFrame, threshold: float) -> dict:
    total_frames = len(df)
    total_hours = (total_frames / TARGET_FPS) / 3600
    episodes = 0
    for _, group in df.sort_values(["video", "time_s"]).groupby("video"):
        flagged = group["pred_prob"].values >= threshold
        starts = np.flatnonzero(flagged & ~np.concatenate(([False], flagged[:-1])))
        episodes += len(starts)
    return {
        "threshold": threshold, "episodes": episodes,
        "monitored_hours": total_hours,
        "episodes_per_hour": episodes / total_hours if total_hours else float("nan"),
    }


def main():
    import sys
    n_clips = int(sys.argv[1]) if len(sys.argv) > 1 else 40
    print(f"Extracting up to {CAP_SECONDS}s continuous per normal clip (n_clips={n_clips})...")
    df = extract_all(n_clips=n_clips)
    print(f"\nTotal frames: {len(df)}  ({len(df) / TARGET_FPS / 60:.1f} minutes monitored)")

    df = add_trend_features(df)
    bundle = joblib.load(OUTPUT_DIR / "precursor_model.joblib")
    model, features = bundle["model"], bundle["features"]
    df["pred_prob"] = model.predict_proba(df[features])[:, 1]

    df.to_csv(OUTPUT_DIR / "continuous_normal_scored.csv", index=False)

    print("\n=== False-alarm episodes on CONTINUOUS normal footage ===")
    for t in (0.5, 0.6, 0.65, 0.75, 0.85):
        stats = false_alarm_episodes(df, t)
        print(f"  threshold={t:.2f}  episodes={stats['episodes']:3d}  "
              f"over {stats['monitored_hours']:.2f}h monitored  "
              f"-> {stats['episodes_per_hour']:.2f} false alerts/hour")

    print("\nFrame-level false-positive rate at each threshold (for comparison with the snippet-based sweep):")
    for t in (0.5, 0.6, 0.65, 0.75, 0.85):
        fpr = (df["pred_prob"] >= t).mean()
        print(f"  threshold={t:.2f}  fpr={fpr:.3f}")


if __name__ == "__main__":
    main()
