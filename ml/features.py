"""Turns a WindowResult's raw per-frame tracked keypoints into richer per-frame
features than plain joint speed - proximity/closing dynamics between people,
and single-person posture cues (raised arms, crouch, torso lean) - aimed at
anomalies (shooting, arson) where aggregate motion speed showed no precursor."""
from __future__ import annotations

import math

import numpy as np

from extract import PersonPose, WindowResult

LEFT, RIGHT = "left_", "right_"


def wrist_raise(person: PersonPose) -> float | None:
    """Max of either wrist's height above its shoulder, normalized by bbox height.
    Positive = wrist above shoulder (raised arm)."""
    best = None
    for side in (LEFT, RIGHT):
        shoulder, wrist = side + "shoulder", side + "wrist"
        if person.valid(shoulder, wrist):
            raise_px = person.pt(shoulder)[1] - person.pt(wrist)[1]  # y grows downward
            value = raise_px / person.bbox_h
            best = value if best is None else max(best, value)
    return best


def crouch_ratio(person: PersonPose) -> float | None:
    """(ankle-to-hip) / (ankle-to-shoulder) vertical span. Lower = more crouched."""
    sides = []
    for side in (LEFT, RIGHT):
        hip, ankle, shoulder = side + "hip", side + "ankle", side + "shoulder"
        if person.valid(hip, ankle, shoulder):
            full = person.pt(ankle)[1] - person.pt(shoulder)[1]
            leg = person.pt(ankle)[1] - person.pt(hip)[1]
            if full > 1e-3:
                sides.append(leg / full)
    return float(np.mean(sides)) if sides else None


def torso_lean(person: PersonPose) -> float | None:
    """Angle (radians) of the shoulder->hip vector from vertical. 0 = upright."""
    if not person.valid("left_shoulder", "right_shoulder", "left_hip", "right_hip"):
        return None
    mid_shoulder = (person.pt("left_shoulder") + person.pt("right_shoulder")) / 2
    mid_hip = (person.pt("left_hip") + person.pt("right_hip")) / 2
    vec = mid_hip - mid_shoulder
    return float(math.atan2(abs(vec[0]), abs(vec[1]) + 1e-6))


def pairwise_distances(people: dict[int, PersonPose]) -> list[float]:
    ids = list(people)
    out = []
    for i in range(len(ids)):
        for j in range(i + 1, len(ids)):
            a, b = people[ids[i]], people[ids[j]]
            dist_px = math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1])
            scale = (a.bbox_diag + b.bbox_diag) / 2
            out.append(dist_px / scale)
    return out


def compute_features(window: WindowResult, fps_effective: float) -> list[dict]:
    rows = []
    prev_people: dict[int, PersonPose] = {}
    prev_speed = None
    for frame in window.frames:
        people = frame.people
        speeds = []
        for track_id, person in people.items():
            prev = prev_people.get(track_id)
            if prev is not None:
                valid = (prev.conf >= 0.3) & (person.conf >= 0.3)
                if valid.any():
                    disp = np.linalg.norm(person.xy[valid] - prev.xy[valid], axis=1)
                    speeds.append(float(disp.mean()) / person.bbox_diag * fps_effective)

        mean_speed = float(np.mean(speeds)) if speeds else 0.0
        max_speed = float(np.max(speeds)) if speeds else 0.0
        jerk = abs(mean_speed - prev_speed) * fps_effective if prev_speed is not None else 0.0
        prev_speed = mean_speed

        dists = pairwise_distances(people)
        min_dist = min(dists) if dists else float("nan")

        wrist_vals = [v for p in people.values() if (v := wrist_raise(p)) is not None]
        crouch_vals = [v for p in people.values() if (v := crouch_ratio(p)) is not None]
        lean_vals = [v for p in people.values() if (v := torso_lean(p)) is not None]

        new_tracks = sum(1 for tid in people if tid not in prev_people)

        rows.append({
            "n_people": len(people),
            "mean_speed": mean_speed,
            "max_speed": max_speed,
            "jerk": jerk,
            "min_pair_dist": min_dist,
            "max_wrist_raise": max(wrist_vals) if wrist_vals else float("nan"),
            "min_crouch_ratio": min(crouch_vals) if crouch_vals else float("nan"),
            "max_torso_lean": max(lean_vals) if lean_vals else float("nan"),
            "new_tracks": new_tracks,
        })
        prev_people = people

    # closing_speed: derivative of min_pair_dist, computed after the fact since it
    # needs the previous frame's min_dist (which may be NaN if <2 people were present).
    for i in range(len(rows)):
        if i == 0 or math.isnan(rows[i]["min_pair_dist"]) or math.isnan(rows[i - 1]["min_pair_dist"]):
            rows[i]["closing_speed"] = float("nan")
        else:
            rows[i]["closing_speed"] = (rows[i - 1]["min_pair_dist"] - rows[i]["min_pair_dist"]) * fps_effective
    return rows
