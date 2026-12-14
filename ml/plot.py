"""Plots each feature aligned to anomaly onset (t=0), binned and averaged across
sampled clips per category, to look for precursor patterns before t=0.

Usage: ml/.venv/bin/python ml/plot.py
"""
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd

OUTPUT_DIR = Path(__file__).parent / "output"
BIN_SECONDS = 1.0
CATEGORIES = ("Arson", "Shooting", "Vandalism", "Fighting")
FEATURES = ["mean_speed", "max_wrist_raise", "max_torso_lean", "min_crouch_ratio", "closing_speed"]


def plot_feature(df: pd.DataFrame, feature: str):
    fig, axes = plt.subplots(2, 2, figsize=(11, 8), sharex=True)
    for ax, category in zip(axes.flat, CATEGORIES):
        sub = df[df["category"] == category].copy()
        sub["time_bin"] = (sub["aligned_time_s"] / BIN_SECONDS).round() * BIN_SECONDS
        binned = sub.groupby("time_bin")[feature].mean()
        ax.plot(binned.index, binned.values, marker="o", markersize=3)
        ax.axvline(0, color="red", linestyle="--", linewidth=1, label="event start")
        ax.set_title(category)
        ax.set_xlabel("seconds relative to annotated event start")
        ax.set_ylabel(feature)
        ax.legend(fontsize=8)
    fig.suptitle(f"{feature} aligned to anomaly onset (averaged across sampled clips)")
    fig.tight_layout()
    out_path = OUTPUT_DIR / f"aligned_{feature}.png"
    fig.savefig(out_path, dpi=150)
    plt.close(fig)
    print(f"Wrote {out_path}")


def print_precursor_table(df: pd.DataFrame):
    anomaly = df[df["category"] != "Normal"]
    print(f"\n{'category':10s} {'feature':18s} {'far-baseline':>13s} {'pre-event(-5..0s)':>18s} {'event':>10s}")
    for category in CATEGORIES:
        sub = anomaly[anomaly["category"] == category]
        pre = sub[(sub["aligned_time_s"] >= -5) & (sub["aligned_time_s"] < 0)]
        far = sub[sub["aligned_time_s"] < -5]
        ev = sub[sub["window"] == "event"]
        for feature in FEATURES:
            print(
                f"{category:10s} {feature:18s} {far[feature].mean():13.4f} "
                f"{pre[feature].mean():18.4f} {ev[feature].mean():10.4f}"
            )


def main():
    df = pd.read_csv(OUTPUT_DIR / "motion_features.csv")
    anomaly = df[df["category"] != "Normal"]
    for feature in FEATURES:
        plot_feature(anomaly, feature)
    print_precursor_table(df)


if __name__ == "__main__":
    main()
