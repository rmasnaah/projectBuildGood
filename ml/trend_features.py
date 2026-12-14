"""Adds trailing-trend features within each (video, window) extraction: the raw
per-frame CSV captures instantaneous readings, but the actual precursor signal
found during exploration was a TREND over several seconds (e.g. crouch ratio
dipping, wrist raise climbing) - a single snapshot doesn't carry that.

Rolling mean smooths frame-to-frame detector noise; delta-since-window-start
captures the accumulated drift that the instantaneous value alone misses.
"""
import pandas as pd

TREND_SOURCE_FEATURES = ["mean_speed", "max_wrist_raise", "min_crouch_ratio", "max_torso_lean", "jerk", "n_people"]
ROLL_FRAMES = 6  # ~1s at the 6fps extraction rate


def add_trend_features(df: pd.DataFrame) -> pd.DataFrame:
    df = df.sort_values(["video", "window", "time_s"]).copy()
    grouped = df.groupby(["video", "window"], sort=False)
    for feat in TREND_SOURCE_FEATURES:
        df[f"{feat}_roll_mean"] = grouped[feat].transform(
            lambda s: s.rolling(ROLL_FRAMES, min_periods=1).mean()
        )
        df[f"{feat}_delta_since_start"] = grouped[feat].transform(lambda s: s - s.iloc[0])
    return df


TREND_FEATURE_NAMES = [f"{feat}_roll_mean" for feat in TREND_SOURCE_FEATURES] + \
    [f"{feat}_delta_since_start" for feat in TREND_SOURCE_FEATURES]
