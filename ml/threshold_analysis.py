"""Sweeps the precursor classifier's decision threshold and reports the
recall/false-positive tradeoff at each point, plus a practical translation of
false-positive rate into "false alarms per hour of monitored normal footage"
(with debouncing: a run of consecutive flagged frames counts as ONE alert, not
one per frame - that's how this would actually fire in a live system).

Usage: ml/.venv/bin/python ml/threshold_analysis.py
"""
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

from train import load_data, cross_validate, OUTPUT_DIR

THRESHOLDS = np.round(np.arange(0.10, 0.96, 0.05), 2)
TARGET_FPS_EFFECTIVE = 6.0  # matches explore.py's --target-fps default used for this CSV


def sweep(train_df: pd.DataFrame, oof: np.ndarray) -> pd.DataFrame:
    y = train_df["label"].values
    is_normal = (train_df["window"] == "normal").values
    is_baseline = (train_df["window"] == "baseline").values
    rows = []
    for t in THRESHOLDS:
        pred = oof >= t
        tp = (pred & (y == 1)).sum()
        fn = ((~pred) & (y == 1)).sum()
        fp = (pred & (y == 0)).sum()
        tn = ((~pred) & (y == 0)).sum()
        recall = tp / (tp + fn)
        fpr = fp / (fp + tn)
        precision = tp / (tp + fp) if (tp + fp) else float("nan")
        fpr_normal = pred[is_normal].mean()
        fpr_baseline = pred[is_baseline].mean()
        rows.append({
            "threshold": t, "recall": recall, "precision": precision,
            "fpr_overall": fpr, "fpr_normal": fpr_normal, "fpr_baseline": fpr_baseline,
        })
    return pd.DataFrame(rows)


def false_alarm_episodes(train_df: pd.DataFrame, oof: np.ndarray, threshold: float) -> dict:
    """Counts contiguous flagged runs per normal clip at a given threshold - a
    run of several consecutive flagged frames is one alert, not several."""
    df = train_df.copy()
    df["pred_prob"] = oof
    normal = df[df["window"] == "normal"].sort_values(["video", "time_s"])
    total_frames = len(normal)
    total_hours = (total_frames / TARGET_FPS_EFFECTIVE) / 3600

    episodes = 0
    for _, group in normal.groupby("video"):
        flagged = (group["pred_prob"].values >= threshold)
        starts = np.flatnonzero(flagged & ~np.concatenate(([False], flagged[:-1])))
        episodes += len(starts)
    return {
        "threshold": threshold,
        "episodes": episodes,
        "monitored_hours": total_hours,
        "episodes_per_hour": episodes / total_hours if total_hours else float("nan"),
    }


def recall_by_category(train_df: pd.DataFrame, oof: np.ndarray, threshold: float) -> pd.Series:
    pre = train_df[train_df["label"] == 1].copy()
    pre["pred"] = oof[train_df["label"].values == 1]
    pre["flagged"] = pre["pred"] >= threshold
    return pre.groupby("category")["flagged"].mean()


def plot_tradeoff(table: pd.DataFrame, chosen: float):
    fig, ax1 = plt.subplots(figsize=(8, 5))
    ax1.plot(table["threshold"], table["recall"], marker="o", color="tab:blue", label="recall (pre_event caught)")
    ax1.set_xlabel("decision threshold")
    ax1.set_ylabel("recall", color="tab:blue")
    ax1.tick_params(axis="y", labelcolor="tab:blue")

    ax2 = ax1.twinx()
    ax2.plot(table["threshold"], table["fpr_overall"], marker="s", color="tab:red", label="false-positive rate")
    ax2.set_ylabel("false-positive rate", color="tab:red")
    ax2.tick_params(axis="y", labelcolor="tab:red")

    ax1.axvline(chosen, color="gray", linestyle="--", linewidth=1)
    ax1.text(chosen + 0.01, 0.05, f"chosen = {chosen}", rotation=90, fontsize=8, color="gray")

    fig.suptitle("Recall vs. false-positive rate across decision thresholds")
    fig.tight_layout()
    out_path = OUTPUT_DIR / "threshold_tradeoff.png"
    fig.savefig(out_path, dpi=150)
    plt.close(fig)
    print(f"Wrote {out_path}")


def main():
    train_df, _ = load_data()
    print("Re-running the same 5-fold GroupKFold CV to get out-of-fold probabilities...")
    oof = cross_validate(train_df)

    table = sweep(train_df, oof)
    pd.set_option("display.width", 120)
    print("\n=== Threshold sweep ===")
    print(table.to_string(index=False, formatters={c: "{:.3f}".format for c in table.columns if c != "threshold"}))

    print("\n=== False-alarm episodes on normal footage (debounced: a run of flagged frames = 1 alert) ===")
    print("  CAVEAT: each normal clip only contributes three independent 5s snippets (10 minutes")
    print("  monitored total), and trend features cold-start at the beginning of each snippet - this")
    print("  inflates episode counts versus what continuous monitoring would actually produce.")
    print("  Treat the per-hour figures below as directional, not a real-world forecast.")
    for t in (0.5, 0.6, 0.65, 0.75, 0.85):
        stats = false_alarm_episodes(train_df, oof, t)
        print(f"  threshold={t:.2f}  episodes={stats['episodes']:3d}  "
              f"over {stats['monitored_hours']:.2f}h monitored  "
              f"-> {stats['episodes_per_hour']:.2f} false alerts/hour")

    chosen = 0.60
    print(f"\n=== Recommended operating point: threshold={chosen} ===")
    row = table[table["threshold"] == chosen].iloc[0]
    print(f"  recall={row['recall']:.3f}  precision={row['precision']:.3f}  "
          f"fpr_overall={row['fpr_overall']:.3f}  fpr_normal={row['fpr_normal']:.3f}  "
          f"fpr_baseline={row['fpr_baseline']:.3f}")
    print("  per-category recall at this threshold:")
    for category, recall in recall_by_category(train_df, oof, chosen).items():
        print(f"    {category:10s} {recall:.3f}")
    stats = false_alarm_episodes(train_df, oof, chosen)
    print(f"  false alerts/hour on normal footage: {stats['episodes_per_hour']:.2f}")

    plot_tradeoff(table, chosen)
    table.to_csv(OUTPUT_DIR / "threshold_sweep.csv", index=False)


if __name__ == "__main__":
    main()
