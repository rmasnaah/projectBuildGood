"""Paths and annotation parsing for the UCF-Crime dataset used in this exploration."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

DOWNLOADS = Path.home() / "Downloads"

CATEGORY_DIRS = {
    "Arson": DOWNLOADS / "Anomaly-Videos-Part-1" / "Arson",
    "Abuse": DOWNLOADS / "Anomaly-Videos-Part-1" / "Abuse",
    "Arrest": DOWNLOADS / "Anomaly-Videos-Part-1" / "Arrest",
    "Assault": DOWNLOADS / "Anomaly-Videos-Part-1" / "Assault",
    "Shooting": DOWNLOADS / "Anomaly-Videos-Part-3" / "Shooting",
    "Robbery": DOWNLOADS / "Anomaly-Videos-Part-3" / "Robbery",
    "Vandalism": DOWNLOADS / "Anomaly-Videos-Part-4" / "Vandalism",
    "Shoplifting": DOWNLOADS / "Anomaly-Videos-Part-4" / "Shoplifting",
    "Stealing": DOWNLOADS / "Anomaly-Videos-Part-4" / "Stealing",
    "Fighting": DOWNLOADS / "Anomaly-Videos-Part-2" / "Fighting",
    "Burglary": DOWNLOADS / "Anomaly-Videos-Part-2" / "Burglary",
    "Explosion": DOWNLOADS / "Anomaly-Videos-Part-2" / "Explosion",
    # RoadAccidents deliberately excluded: vehicle-collision footage has no
    # human-pose precursor behavior to model here.
}
NORMAL_DIR = DOWNLOADS / "Testing_Normal_Videos_Anomaly"
ANNOTATION_FILE = (
    DOWNLOADS
    / "Temporal_Anomaly_Annotation_For_Testing_Videos"
    / "Txt_formate"
    / "Temporal_Anomaly_Annotation.txt"
)


@dataclass(frozen=True)
class AnomalyAnnotation:
    video_name: str
    category: str
    intervals: tuple[tuple[int, int], ...]  # (start_frame, end_frame), inclusive, 0+ entries

    def first_interval(self) -> tuple[int, int] | None:
        return self.intervals[0] if self.intervals else None


def load_annotations() -> dict[str, AnomalyAnnotation]:
    """Parses Temporal_Anomaly_Annotation.txt into {video_name: AnomalyAnnotation}."""
    annotations: dict[str, AnomalyAnnotation] = {}
    for line in ANNOTATION_FILE.read_text().splitlines():
        parts = line.split()
        if len(parts) < 6:
            continue
        video_name, category = parts[0], parts[1]
        nums = [int(x) for x in parts[2:6]]
        intervals = tuple((nums[i], nums[i + 1]) for i in (0, 2) if nums[i] >= 0 and nums[i + 1] >= 0)
        annotations[video_name] = AnomalyAnnotation(video_name, category, intervals)
    return annotations


def resolve_video_path(video_name: str, category: str) -> Path:
    if category == "Normal":
        return NORMAL_DIR / video_name
    return CATEGORY_DIRS[category] / video_name


def pick_sample(annotations: dict[str, AnomalyAnnotation], category: str, n: int) -> list[AnomalyAnnotation]:
    """First n annotated videos for a category that have at least one real interval and exist on disk."""
    picked = []
    for ann in annotations.values():
        if ann.category != category or not ann.intervals:
            continue
        path = resolve_video_path(ann.video_name, ann.category)
        if path.exists():
            picked.append(ann)
        if len(picked) >= n:
            break
    return picked


def pick_normal_sample(annotations: dict[str, AnomalyAnnotation], n: int) -> list[AnomalyAnnotation]:
    picked = []
    for ann in annotations.values():
        if ann.category != "Normal":
            continue
        path = resolve_video_path(ann.video_name, ann.category)
        if path.exists():
            picked.append(ann)
        if len(picked) >= n:
            break
    return picked
