"""Thin wrapper around the Roboflow "cctv-improved/1" weapon-detection model
(hammer, knife, handgun, rifle, baton, crowbar), called via Roboflow's hosted
Serverless Cloud API. Used only against pre-recorded dataset clips here, not
live camera frames - the production app's "local" privacy design would need a
locally-run export of this model instead, not this cloud-API client.
"""
import os
from pathlib import Path

import cv2
import numpy as np
from dotenv import load_dotenv
from inference_sdk import InferenceConfiguration, InferenceHTTPClient

load_dotenv(Path(__file__).parent / ".env")

MODEL_ID = "cctv-improved/1"
_client: InferenceHTTPClient | None = None


def get_client() -> InferenceHTTPClient:
    global _client
    if _client is None:
        api_key = os.environ.get("ROBOFLOW_API_KEY")
        if not api_key:
            raise RuntimeError("ROBOFLOW_API_KEY not set (expected in ml/.env)")
        _client = InferenceHTTPClient(
            api_url="https://serverless.roboflow.com", api_key=api_key,
        ).configure(InferenceConfiguration(api_key_transport="header"))
    return _client


def detect_weapons(frame: np.ndarray) -> list[dict]:
    """frame: BGR image (as read by cv2). Returns a list of {class, confidence, x, y, width, height}."""
    client = get_client()
    result = client.infer(frame, model_id=MODEL_ID)
    return result.get("predictions", [])


def max_weapon_confidence(detections: list[dict]) -> float:
    return max((d["confidence"] for d in detections), default=0.0)
