"""Server-side facial detection and embedding extraction service.

Strictly requires OpenCV Zoo deep-learning ONNX models:
- Detector: YuNet (`face_detection_yunet_2023mar.onnx`, score_threshold >= 0.82)
- Recognizer: SFace (`face_recognition_sface_2021dec.onnx`, 128-d aligned facial embedding)

Never falls back to insecure heuristic descriptors (Haar/HOG) so non-face frames
(walls, ceilings, covered cameras) are strictly rejected.
"""

import threading
from typing import Optional
import cv2
import numpy as np
from fastapi import HTTPException, status

from app.core.config import settings
from app.services.image_utils import cosine_similarity

YUNET_FILENAME = "face_detection_yunet_2023mar.onnx"
SFACE_FILENAME = "face_recognition_sface_2021dec.onnx"
YUNET_SCORE_THRESHOLD = 0.82
MIN_FACE_SIZE_PX = 60

_SFACE_LOCK = threading.Lock()


class FaceRecognitionService:
    def __init__(self) -> None:
        self._yunet_path = settings.models_dir / YUNET_FILENAME
        self._sface_path = settings.models_dir / SFACE_FILENAME
        self._sface_recognizer = None
        self._detectors: dict[tuple[int, int], tuple[cv2.FaceDetectorYN, threading.Lock]] = {}
        self._detectors_lock = threading.Lock()
        self._load_models()

    def _load_models(self) -> None:
        if self._sface_path.exists() and self._sface_recognizer is None:
            try:
                self._sface_recognizer = cv2.FaceRecognizerSF.create(
                    str(self._sface_path), ""
                )
            except Exception:
                self._sface_recognizer = None

    def _get_detector(self, w: int, h: int) -> tuple[cv2.FaceDetectorYN, threading.Lock]:
        key = (w, h)
        with self._detectors_lock:
            if key not in self._detectors:
                det = cv2.FaceDetectorYN.create(
                    str(self._yunet_path),
                    "",
                    (w, h),
                    score_threshold=YUNET_SCORE_THRESHOLD,
                    nms_threshold=0.3,
                )
                self._detectors[key] = (det, threading.Lock())
            return self._detectors[key]

    @property
    def models_ready(self) -> bool:
        self._load_models()
        return self._yunet_path.exists() and self._sface_recognizer is not None

    @property
    def active_model_name(self) -> str:
        return "yunet+sface-onnx" if self.models_ready else "models-missing"

    def _require_models(self) -> None:
        if not self.models_ready:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Facial recognition ONNX models (YuNet + SFace) are not loaded.",
            )

    def detect_primary_face(self, image: np.ndarray) -> Optional[tuple[np.ndarray, list[int]]]:
        """Returns (raw_yunet_face_row, [x, y, w, h]) only for high-confidence human faces."""
        self._require_models()
        h, w = image.shape[:2]

        detector, det_lock = self._get_detector(w, h)
        with det_lock:
            _, faces = detector.detect(image)
        if faces is None or len(faces) == 0:
            return None

        valid_faces = []
        for f in faces:
            fx, fy, fw, fh = [int(v) for v in f[:4]]
            score = float(f[14]) if len(f) > 14 else 0.0
            if score >= YUNET_SCORE_THRESHOLD and fw >= MIN_FACE_SIZE_PX and fh >= MIN_FACE_SIZE_PX:
                x1 = max(0, fx)
                y1 = max(0, fy)
                valid_faces.append((f, [x1, y1, min(w - x1, fw), min(h - y1, fh)]))

        if not valid_faces:
            return None

        return max(valid_faces, key=lambda item: item[1][2] * item[1][3])

    def extract_embedding_from_detected(
        self, image: np.ndarray, raw_face_row: np.ndarray, bbox: list[int]
    ) -> tuple[np.ndarray, list[int], float, str]:
        """Extracts an aligned 128-d SFace ONNX facial embedding from an already-detected face."""
        self._require_models()
        x, y, fw, fh = bbox
        crop = image[y : y + fh, x : x + fw]
        gray_crop = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
        sharpness = float(cv2.Laplacian(gray_crop, cv2.CV_64F).var())
        quality_score = min(1.0, max(0.1, sharpness / 250.0))

        with _SFACE_LOCK:
            aligned = self._sface_recognizer.alignCrop(image, raw_face_row)
            feat = self._sface_recognizer.feature(aligned).flatten().astype(np.float32).copy()
        norm = float(np.linalg.norm(feat))
        if norm > 0:
            feat = feat / norm
        return feat, bbox, quality_score, "yunet+sface-onnx"

    def extract_embedding(
        self, image: np.ndarray
    ) -> tuple[np.ndarray, list[int], float, str]:
        """Extracts an aligned 128-d SFace ONNX facial embedding and quality score."""
        self._require_models()
        detected = self.detect_primary_face(image)
        if detected is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="No clear face detected. Position your face clearly in good lighting.",
            )

        raw_face_row, bbox = detected
        return self.extract_embedding_from_detected(image, raw_face_row, bbox)

    def enroll_from_frames(self, images: list[np.ndarray]) -> tuple[list[float], str, float]:
        self._require_models()
        embeddings = []
        qualities = []

        for img in images:
            try:
                emb, _bbox, qual, _model = self.extract_embedding(img)
                embeddings.append(emb)
                qualities.append(qual)
            except HTTPException:
                continue

        required = max(1, (len(images) + 1) // 2)
        if len(embeddings) < required:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Could not detect a clear face across enough enrollment frames. Keep your face centered and well-lit.",
            )

        mean_emb = np.mean(np.stack(embeddings, axis=0), axis=0)
        norm = float(np.linalg.norm(mean_emb))
        if norm > 0:
            mean_emb = mean_emb / norm

        return mean_emb.tolist(), "yunet+sface-onnx", round(float(np.mean(qualities)), 4)

    def verify_face(
        self,
        image: np.ndarray,
        reference_embedding: list[float],
        detected: Optional[tuple[np.ndarray, list[int]]] = None,
    ) -> dict:
        self._require_models()
        if detected is None:
            detected = self.detect_primary_face(image)
        if detected is None:
            return {
                "face_detected": False,
                "matched": False,
                "confidence": 0.0,
                "model_name": "yunet+sface-onnx",
                "bbox": None,
            }

        raw_face_row, bbox = detected
        emb, bbox, _qual, model_used = self.extract_embedding_from_detected(
            image, raw_face_row, bbox
        )
        ref = np.asarray(reference_embedding, dtype=np.float32)
        if ref.shape != emb.shape:
            confidence = 0.0
        else:
            confidence = round(cosine_similarity(emb, ref), 4)

        return {
            "face_detected": True,
            "matched": confidence >= settings.face_match_threshold,
            "confidence": confidence,
            "model_name": model_used,
            "bbox": bbox,
        }


face_service = FaceRecognitionService()
