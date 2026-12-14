"""Sweeps (threshold x minimum-run-duration) jointly: a frame-level false-positive
rate doesn't equal a usable alert rate, because single-frame noise blips each
count as a separate "episode." Requiring the flag to stay above threshold for a
minimum duration before firing should cut false alarms sharply while barely
touching recall, since real precursor behavior spans several seconds by
construction (that's the whole premise of the trend features).

Recall here is CLIP-LEVEL (did we fire at least one qualifying alert anywhere
in this clip's pre_event window), which is the metric that actually matters for
a security system - not frame-level recall.

Usage: ml/.venv/bin/python ml/debounce_analysis.py
"""
import numpy as np
import pandas as pd

from train import load_data, cross_validate, OUTPUT_DIR

TARGET_FPS = 6.0
THRESHOLDS = (0.5, 0.6, 0.75, 0.85, 0.90, 0.95)
MIN_RUN_SECONDS = (0, 0.5, 1, 2, 3, 5)


def qualifying_episode_count(flagged: np.ndarray, min_run_frames: int) -> int:
    if min_run_frames <= 1:
        starts = np.flatnonzero(flagged & ~np.concatenate(([False], flagged[:-1])))
        return len(starts)
    episodes = 0
    run_len = 0
    counted = False
    for f in flagged:
        if f:
            run_len += 1
            if run_len >= min_run_frames and not counted:
                episodes += 1
                counted = True
        else:
            run_len = 0
            counted = False
    return episodes


def any_qualifying_episode(flagged: np.ndarray, min_run_frames: int) -> bool:
    return qualifying_episode_count(flagged, min_run_frames) > 0


def main():
    print("Loading continuous normal scoring (from continuous_normal.py)...")
    normal_df = pd.read_csv(OUTPUT_DIR / "continuous_normal_scored.csv").sort_values(["video", "time_s"])
    total_hours = len(normal_df) / TARGET_FPS / 3600
    print(f"  {len(normal_df)} frames, {total_hours * 60:.1f} minutes monitored, "
          f"{normal_df['video'].nunique()} clips")

    print("\nRe-running GroupKFold CV for out-of-fold pre_event probabilities...")
    train_df, _ = load_data()
    oof = cross_validate(train_df)
    train_df = train_df.copy()
    train_df["pred_prob"] = oof
    pre_event = train_df[train_df["label"] == 1].sort_values(["video", "time_s"])
    n_pre_event_clips = pre_event["video"].nunique()

    rows = []
    for threshold in THRESHOLDS:
        for min_run_s in MIN_RUN_SECONDS:
            min_run_frames = max(1, round(min_run_s * TARGET_FPS))

            total_episodes = 0
            for _, g in normal_df.groupby("video"):
                flagged = (g["pred_prob"].values >= threshold)
                total_episodes += qualifying_episode_count(flagged, min_run_frames)
            episodes_per_hour = total_episodes / total_hours

            caught = 0
            for _, g in pre_event.groupby("video"):
                flagged = (g["pred_prob"].values >= threshold)
                caught += any_qualifying_episode(flagged, min_run_frames)
            clip_recall = caught / n_pre_event_clips

            rows.append({
                "threshold": threshold, "min_run_s": min_run_s,
                "false_alerts_per_hour": episodes_per_hour,
                "clip_recall": clip_recall,
            })

    table = pd.DataFrame(rows)
    print("\n=== threshold x min-run-duration sweep ===")
    print(table.to_string(index=False, formatters={
        "false_alerts_per_hour": "{:.2f}".format, "clip_recall": "{:.3f}".format,
    }))
    table.to_csv(OUTPUT_DIR / "debounce_sweep.csv", index=False)
    print(f"\nWrote {OUTPUT_DIR / 'debounce_sweep.csv'}")


if __name__ == "__main__":
    main()
