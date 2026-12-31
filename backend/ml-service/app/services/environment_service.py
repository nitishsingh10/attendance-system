"""Classroom Environment Verification Service (Spec Section 4).

Maintains a strictly SEPARATE representation from facial identity:
- Masks out the student's detected face bounding box (plus margin) before extracting
  the classroom background descriptor.
- Compares the capture's background scene descriptor against curated multi-angle
  reference descriptors stored per classroom under `data/classrooms/<classroom_id>/`.
"""

import fcntl
import json
import os
import re
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Optional
import cv2
import numpy as np
from fastapi import HTTPException, status

from app.core.config import settings
from app.services.image_utils import cosine_similarity

SAFE_CLASSROOM_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_ENV_FILE_LOCK = threading.Lock()


class EnvironmentService:
    def _classroom_file(self, classroom_id: str) -> Path:
        if not SAFE_CLASSROOM_ID_RE.fullmatch(classroom_id or ""):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid classroom_id format.",
            )
        folder = (settings.classrooms_dir / classroom_id).resolve()
        if folder.parent != settings.classrooms_dir.resolve():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid classroom storage path.",
            )
        folder.mkdir(parents=True, exist_ok=True)
        return folder / "references.json"

    def _load_references(self, classroom_id: str) -> list[dict]:
        path = self._classroom_file(classroom_id)
        if not path.exists():
            return []
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return []

    def _mutate_references(self, classroom_id: str, mutator) -> tuple[list[dict], object]:
        path = self._classroom_file(classroom_id)
        lock_path = path.with_suffix(".lock")
        with _ENV_FILE_LOCK:
            with open(lock_path, "a+") as lock_file:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
                try:
                    refs = []
                    if path.exists():
                        try:
                            refs = json.loads(path.read_text(encoding="utf-8"))
                        except Exception:
                            refs = []
                    updated_refs, result = mutator(refs)
                    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), suffix=".tmp")
                    try:
                        with os.fdopen(fd, "w", encoding="utf-8") as tmp_f:
                            json.dump(updated_refs, tmp_f, indent=2)
                            tmp_f.flush()
                            os.fsync(tmp_f.fileno())
                        os.replace(tmp_name, path)
                    except Exception:
                        if os.path.exists(tmp_name):
                            os.unlink(tmp_name)
                        raise
                    return updated_refs, result
                finally:
                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)

    def extract_scene_descriptor(
        self, image: np.ndarray, face_bbox: Optional[list[int]] = None
    ) -> np.ndarray:
        """Extracts a 224-d spatial color + edge-structure scene descriptor excluding the face."""
        h, w = image.shape[:2]
        mask = np.ones((h, w), dtype=np.uint8) * 255

        if face_bbox:
            x, y, fw, fh = face_bbox
            pad_x = int(fw * 0.25)
            pad_y = int(fh * 0.25)
            x1 = max(0, x - pad_x)
            y1 = max(0, y - pad_y)
            x2 = min(w, x + fw + pad_x)
            y2 = min(h, y + fh + pad_y)
            mask[y1:y2, x1:x2] = 0

        resized = cv2.resize(image, (256, 256), interpolation=cv2.INTER_AREA)
        resized_mask = cv2.resize(mask, (256, 256), interpolation=cv2.INTER_NEAREST)

        hsv = cv2.cvtColor(resized, cv2.COLOR_BGR2HSV)
        gray = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY)

        gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
        mag, ang = cv2.cartToPolar(gx, gy, angleInDegrees=True)

        features: list[np.ndarray] = []

        # 2x2 spatial grid of HSV color histograms (4 quadrants * 32 bins = 128 dims)
        for gy_idx in range(2):
            for gx_idx in range(2):
                y0, y1 = gy_idx * 128, (gy_idx + 1) * 128
                x0, x1 = gx_idx * 128, (gx_idx + 1) * 128
                sub_hsv = hsv[y0:y1, x0:x1]
                sub_mask = resized_mask[y0:y1, x0:x1]
                h_hist = cv2.calcHist([sub_hsv], [0], sub_mask, [16], [0, 180]).flatten()
                s_hist = cv2.calcHist([sub_hsv], [1], sub_mask, [8], [0, 256]).flatten()
                v_hist = cv2.calcHist([sub_hsv], [2], sub_mask, [8], [0, 256]).flatten()
                quad = np.concatenate([h_hist, s_hist, v_hist]).astype(np.float32)
                norm = float(np.linalg.norm(quad))
                if norm > 0:
                    quad = quad / norm
                features.append(quad)

        # 2x2 spatial grid of edge-orientation histograms (4 quadrants * 24 bins = 96 dims)
        for gy_idx in range(2):
            for gx_idx in range(2):
                y0, y1 = gy_idx * 128, (gy_idx + 1) * 128
                x0, x1 = gx_idx * 128, (gx_idx + 1) * 128
                sub_ang = ang[y0:y1, x0:x1]
                sub_mag = mag[y0:y1, x0:x1] * (resized_mask[y0:y1, x0:x1] > 0)
                e_hist, _ = np.histogram(sub_ang, bins=24, range=(0, 360), weights=sub_mag)
                e_hist = e_hist.astype(np.float32)
                norm = float(np.linalg.norm(e_hist))
                if norm > 0:
                    e_hist = e_hist / norm
                features.append(e_hist)

        descriptor = np.concatenate(features).astype(np.float32)
        total_norm = float(np.linalg.norm(descriptor))
        if total_norm > 0:
            descriptor = descriptor / total_norm
        return descriptor

    def enroll_classroom_reference(
        self,
        classroom_id: str,
        image: np.ndarray,
        angle_label: str,
        lighting_condition: str = "normal",
    ) -> dict:
        descriptor = self.extract_scene_descriptor(image, face_bbox=None)
        reference_id = str(uuid.uuid4())
        entry = {
            "reference_id": reference_id,
            "angle_label": angle_label,
            "lighting_condition": lighting_condition,
            "descriptor": descriptor.tolist(),
        }
        updated_refs, _ = self._mutate_references(
            classroom_id,
            lambda refs: ([*refs, entry], None),
        )
        return {
            "reference_id": reference_id,
            "classroom_id": classroom_id,
            "total_references": len(updated_refs),
            "descriptor_dim": int(descriptor.size),
        }

    def delete_classroom_reference(self, classroom_id: str, reference_id: str) -> int:
        updated_refs, _ = self._mutate_references(
            classroom_id,
            lambda refs: ([r for r in refs if r.get("reference_id") != reference_id], None),
        )
        return len(updated_refs)

    def verify_environment(
        self,
        image: np.ndarray,
        classroom_id: Optional[str],
        face_bbox: Optional[list[int]] = None,
    ) -> dict:
        if not classroom_id:
            return {
                "evaluated": False,
                "matched": False,
                "confidence": 0.0,
                "matched_angle": None,
                "reference_count": 0,
            }

        refs = self._load_references(classroom_id)
        if not refs:
            return {
                "evaluated": False,
                "matched": False,
                "confidence": 0.0,
                "matched_angle": None,
                "reference_count": 0,
            }

        probe = self.extract_scene_descriptor(image, face_bbox=face_bbox)
        best_score = 0.0
        best_angle = None

        for ref in refs:
            ref_vec = np.asarray(ref["descriptor"], dtype=np.float32)
            score = cosine_similarity(probe, ref_vec)
            if score > best_score:
                best_score = score
                best_angle = ref.get("angle_label")

        best_score = round(best_score, 4)
        return {
            "evaluated": True,
            "matched": best_score >= settings.environment_match_threshold,
            "confidence": best_score,
            "matched_angle": best_angle,
            "reference_count": len(refs),
        }


environment_service = EnvironmentService()
