"""Trains a precursor classifier: given a single frame's pose-derived features,
predict whether it falls in the window BEFORE an anomaly starts (pre_event=1)
vs. an ordinary moment (baseline/normal=0). "event" frames (the anomaly itself)
are excluded from training entirely - this is an early-warning task, not
detection - but scored afterward as a sanity check.

Evaluation uses GroupKFold by video so no frames from the same clip leak
across train/test (frames within a clip are highly correlated).

Usage: ml/.venv/bin/python ml/train.py
"""
from pathlib import Path

import joblib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import (
    RocCurveDisplay, PrecisionRecallDisplay, roc_auc_score, average_precision_score,
    confusion_matrix,
)
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.inspection import permutation_importance

from trend_features import add_trend_features, TREND_FEATURE_NAMES

OUTPUT_DIR = Path(__file__).parent / "output"
RAW_FEATURES = [
    "mean_speed", "max_speed", "jerk", "n_people", "min_pair_dist",
    "closing_speed", "max_wrist_raise", "min_crouch_ratio", "max_torso_lean",
]
FEATURES = RAW_FEATURES + TREND_FEATURE_NAMES
N_SPLITS = 5
DECISION_THRESHOLD = 0.5


def load_data():
    df = pd.read_csv(OUTPUT_DIR / "motion_features.csv")
    df = add_trend_features(df)
    train_df = df[df["window"] != "event"].copy()
    train_df["label"] = (train_df["window"] == "pre_event").astype(int)
    event_df = df[df["window"] == "event"].copy()
    return train_df, event_df


def cross_validate(train_df: pd.DataFrame) -> np.ndarray:
    """Returns out-of-fold predicted probabilities, aligned to train_df's index."""
    X = train_df[FEATURES].values
    y = train_df["label"].values
    groups = train_df["video"].values
    oof = np.full(len(train_df), np.nan)

    cv = StratifiedGroupKFold(n_splits=N_SPLITS, shuffle=True, random_state=0)
    for fold, (train_idx, test_idx) in enumerate(cv.split(X, y, groups)):
        model = HistGradientBoostingClassifier(
            max_iter=200, max_depth=4, learning_rate=0.08,
            class_weight="balanced", random_state=0,
        )
        model.fit(X[train_idx], y[train_idx])
        oof[test_idx] = model.predict_proba(X[test_idx])[:, 1]
        test_groups = set(groups[test_idx])
        print(f"  fold {fold}: {len(train_idx)} train / {len(test_idx)} test frames, "
              f"{len(test_groups)} held-out videos")
    return oof


def report(train_df: pd.DataFrame, oof: np.ndarray):
    y = train_df["label"].values
    auc = roc_auc_score(y, oof)
    ap = average_precision_score(y, oof)
    print(f"\nOut-of-fold ROC-AUC: {auc:.3f}   Average precision (PR-AUC): {ap:.3f}")

    preds = (oof >= DECISION_THRESHOLD).astype(int)
    cm = confusion_matrix(y, preds)
    tn, fp, fn, tp = cm.ravel()
    print(f"At threshold {DECISION_THRESHOLD}: TP={tp} FP={fp} FN={fn} TN={tn}")
    print(f"  Recall (pre_event caught): {tp / (tp + fn):.3f}")
    print(f"  False-positive rate (normal/baseline flagged): {fp / (fp + tn):.3f}")

    print("\nPer-category recall on pre_event frames (fraction flagged >= threshold):")
    pre = train_df[train_df["label"] == 1].copy()
    pre["pred"] = oof[train_df["label"] == 1]
    for category, group in pre.groupby("category"):
        rate = (group["pred"] >= DECISION_THRESHOLD).mean()
        print(f"  {category:10s} n={len(group):4d}  recall={rate:.3f}")

    print("\nFalse-positive rate by negative source:")
    neg = train_df[train_df["label"] == 0].copy()
    neg["pred"] = oof[train_df["label"] == 0]
    for window, group in neg.groupby("window"):
        rate = (group["pred"] >= DECISION_THRESHOLD).mean()
        print(f"  {window:10s} n={len(group):4d}  false-positive-rate={rate:.3f}")

    return auc, ap


def sanity_check_event_rows(model: HistGradientBoostingClassifier, event_df: pd.DataFrame):
    X = event_df[FEATURES].values
    probs = model.predict_proba(X)[:, 1]
    event_df = event_df.copy()
    event_df["pred"] = probs
    print("\nSanity check - mean predicted precursor-probability DURING the event itself")
    print("(never trained on these rows; a classifier that generalizes should score them high too):")
    for category, group in event_df.groupby("category"):
        print(f"  {category:10s} mean_pred={group['pred'].mean():.3f}")


def plot_curves(y, oof):
    fig, axes = plt.subplots(1, 2, figsize=(11, 5))
    RocCurveDisplay.from_predictions(y, oof, ax=axes[0])
    axes[0].set_title("ROC curve (out-of-fold)")
    PrecisionRecallDisplay.from_predictions(y, oof, ax=axes[1])
    axes[1].set_title("Precision-Recall curve (out-of-fold)")
    fig.tight_layout()
    out_path = OUTPUT_DIR / "classifier_curves.png"
    fig.savefig(out_path, dpi=150)
    plt.close(fig)
    print(f"\nWrote {out_path}")


def plot_importance(model, train_df):
    result = permutation_importance(
        model, train_df[FEATURES], train_df["label"],
        n_repeats=10, random_state=0, scoring="roc_auc",
    )
    order = result.importances_mean.argsort()[::-1]
    fig, ax = plt.subplots(figsize=(7, 5))
    ax.barh(
        [FEATURES[i] for i in order][::-1],
        result.importances_mean[order][::-1],
        xerr=result.importances_std[order][::-1],
    )
    ax.set_xlabel("permutation importance (drop in ROC-AUC)")
    ax.set_title("Feature importance (full-data model)")
    fig.tight_layout()
    out_path = OUTPUT_DIR / "feature_importance.png"
    fig.savefig(out_path, dpi=150)
    plt.close(fig)
    print(f"Wrote {out_path}")


def main():
    import sys
    train_df, event_df = load_data()
    if "--no-people-count" in sys.argv:
        global FEATURES
        FEATURES = [f for f in FEATURES if not f.startswith("n_people")]
        print(f"(ablation: dropped n_people-based features, {len(FEATURES)} remain)")
    print(f"Training rows: {len(train_df)} ({train_df['label'].sum()} pre_event / "
          f"{(train_df['label'] == 0).sum()} baseline+normal), "
          f"{train_df['video'].nunique()} videos")

    oof = cross_validate(train_df)
    auc, ap = report(train_df, oof)
    plot_curves(train_df["label"].values, oof)

    # Final model trained on everything, for the sanity check + saved artifact.
    final_model = HistGradientBoostingClassifier(
        max_iter=200, max_depth=4, learning_rate=0.08, class_weight="balanced", random_state=0,
    )
    final_model.fit(train_df[FEATURES], train_df["label"])
    plot_importance(final_model, train_df)
    sanity_check_event_rows(final_model, event_df)

    model_path = OUTPUT_DIR / "precursor_model.joblib"
    joblib.dump({"model": final_model, "features": FEATURES}, model_path)
    print(f"\nSaved model to {model_path}")
    print(f"(trained on {len(train_df)} frames across {train_df['video'].nunique()} videos; "
          f"out-of-fold AUC={auc:.3f}, AP={ap:.3f} - treat as a small-sample exploratory result)")


if __name__ == "__main__":
    main()
