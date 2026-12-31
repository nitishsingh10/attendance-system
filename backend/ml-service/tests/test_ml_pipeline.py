"""Pytest suite for internal ML service authentication, environment descriptor isolation, and liveness."""

import base64
import hashlib
import hmac
import json
import time
import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.main import app
from app.core.config import settings
from app.services.environment_service import environment_service
from app.services.liveness_service import liveness_service


client = TestClient(app)


def _auth_headers(method: str, path: str, payload: dict) -> dict[str, str]:
    raw_body = json.dumps(payload).encode("utf-8")
    ts = str(int(time.time() * 1000))
    body_hash = hashlib.sha256(raw_body).hexdigest()
    canonical = f"{ts}:{method.upper()}:{path}:{body_hash}"
    sig = hmac.new(
        settings.ml_internal_secret.encode("utf-8"),
        canonical.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return {
        "Content-Type": "application/json",
        "X-ML-Timestamp": ts,
        "X-ML-Signature": sig,
    }


def _encode_png(img: np.ndarray) -> str:
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return base64.b64encode(buf.tobytes()).decode("ascii")


def test_health_endpoint():
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


def test_internal_auth_blocks_unauthenticated_calls():
    res = client.post("/v1/face/enroll", json={"images_base64": ["abc"]})
    assert res.status_code == 401


def test_internal_auth_rejects_cross_endpoint_or_tampered_body_replay():
    payload = {"images_base64": ["abc"]}
    headers = _auth_headers("POST", "/v1/face/enroll", payload)
    # Tampered body with valid signature for original payload must fail
    res = client.post(
        "/v1/face/enroll",
        headers=headers,
        data=json.dumps({"images_base64": ["tampered"]}),
    )
    assert res.status_code == 403
    # Replaying signature across a different path must fail
    res2 = client.post(
        "/v1/environment/delete-reference",
        headers=headers,
        data=json.dumps(payload),
    )
    assert res2.status_code == 403


def test_classroom_environment_enroll_and_match_with_face_masking(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "ml_data_dir", tmp_path)

    # Create a distinctive synthetic classroom scene (gradient walls + geometric board)
    room = np.zeros((256, 256, 3), dtype=np.uint8)
    room[:, :128] = (210, 180, 140)
    room[:, 128:] = (45, 95, 50)
    cv2.rectangle(room, (30, 30), (220, 110), (250, 250, 250), 3)

    b64 = _encode_png(room)
    payload = {
        "classroom_id": "test-room-101",
        "image_base64": b64,
        "angle_label": "front-center",
        "lighting_condition": "daylight",
    }
    res = client.post(
        "/v1/environment/enroll-classroom",
        headers=_auth_headers("POST", "/v1/environment/enroll-classroom", payload),
        data=json.dumps(payload),
    )
    assert res.status_code == 200
    data = res.json()
    assert data["total_references"] == 1

    # Verify same scene even when a face region in the center is masked out
    probe = room.copy()
    cv2.rectangle(probe, (95, 80), (155, 160), (10, 10, 220), -1)
    env_res = environment_service.verify_environment(
        probe, classroom_id="test-room-101", face_bbox=[95, 80, 60, 80]
    )
    assert env_res["evaluated"] is True
    assert env_res["confidence"] >= 0.75
    assert env_res["matched"] is True


def test_liveness_flags_static_identical_frames():
    frame = np.random.default_rng(42).integers(40, 200, (200, 200, 3), dtype=np.uint8)
    res = liveness_service.analyze([frame, frame.copy()], [[40, 40, 100, 100], [40, 40, 100, 100]], "blink")
    assert "static_frame_replay_suspected" in res["flags"]
    assert res["score"] < 0.65


def test_pipeline_rejects_blank_or_no_face_frames():
    blank = np.full((320, 320, 3), 180, dtype=np.uint8)
    b64 = _encode_png(blank)
    payload = {
        "frames_base64": [b64, b64, b64],
        "reference_embedding": [0.1] * 128,
        "liveness_challenge": "blink",
    }
    res = client.post(
        "/v1/pipeline/verify",
        headers=_auth_headers("POST", "/v1/pipeline/verify", payload),
        data=json.dumps(payload),
    )
    assert res.status_code == 200
    body = res.json()
    assert body["face"]["face_detected"] is False
    assert body["face"]["matched"] is False
    assert body["face"]["confidence"] == 0.0
    assert body["liveness"]["passed"] is False


def test_liveness_enforces_active_challenge_even_with_multiple_frames():
    rng = np.random.default_rng(7)
    f1 = rng.integers(50, 210, (240, 240, 3), dtype=np.uint8)
    f2 = f1.copy()
    # Slight pixel noise to pass static check, but zero horizontal head movement for turn_left
    f2[10:20, 10:20] = (f2[10:20, 10:20].astype(np.int16) + 25).clip(0, 255).astype(np.uint8)
    res = liveness_service.analyze(
        [f1, f2],
        [[60, 60, 100, 100], [60, 60, 100, 100]],
        challenge="turn_left",
    )
    assert res["challenge_verified"] is False
    assert res["passed"] is False
    assert "active_challenge_landmarks_missing:turn_left" in res["flags"]


def test_liveness_rejects_flat_2d_photo_shifted_horizontally():
    rng = np.random.default_rng(11)
    f1 = rng.integers(40, 210, (240, 240, 3), dtype=np.uint8)
    f2 = rng.integers(40, 210, (240, 240, 3), dtype=np.uint8)
    # Simulate 2D translated landmarks (eyes + nose shift equally -> identical yaw ratio)
    r1 = np.array([40, 40, 100, 100, 70, 80, 110, 80, 90, 95, 75, 115, 105, 115, 0.99], dtype=np.float32)
    r2 = r1.copy()
    r2[0] += 18
    r2[4] += 18
    r2[6] += 18
    r2[8] += 18
    res = liveness_service.analyze(
        [f1, f2],
        [[40, 40, 100, 100], [58, 40, 100, 100]],
        challenge="turn_left",
        raw_faces=[r1, r2],
    )
    assert res["challenge_verified"] is False
    assert any("flat_or_no_yaw" in f for f in res["flags"])


def test_liveness_accepts_3d_yaw_parallax_with_landmark_shift():
    rng = np.random.default_rng(13)
    f1 = rng.integers(40, 210, (260, 260, 3), dtype=np.uint8)
    f2 = np.clip(f1.astype(np.int16) + 8, 0, 255).astype(np.uint8)
    # Simulate genuine 3D head turn: nose moves disproportionately toward one eye
    r1 = np.array([50, 50, 140, 140, 90, 95, 150, 95, 120, 115, 98, 145, 142, 145, 0.99], dtype=np.float32)
    r2 = r1.copy()
    r2[8] = 104  # Nose shifts closer to eye -> clear yaw parallax (>0.08)
    res = liveness_service.analyze(
        [f1, f2],
        [[50, 50, 140, 140], [50, 50, 140, 140]],
        challenge="turn_left",
        raw_faces=[r1, r2],
    )
    assert res["challenge_verified"] is True


def test_image_decoder_rejects_non_image_zero_bytes():
    zero_b64 = base64.b64encode(b"\x00" * 200).decode("ascii")
    payload = {
        "frames_base64": [zero_b64],
        "reference_embedding": [0.1] * 128,
    }
    res = client.post(
        "/v1/pipeline/verify",
        headers=_auth_headers("POST", "/v1/pipeline/verify", payload),
        data=json.dumps(payload),
    )
    assert res.status_code == 400

