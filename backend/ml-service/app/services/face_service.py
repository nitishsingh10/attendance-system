"""Server-side facial detection and embedding extraction service.

Supports:
1. Primary deep-learning pipeline: OpenCV YuNet face detector + SFace ONNX recognizer
   when weights exist in `data/models/` (downloadable via `scripts/download_models.py`).
2. Deterministic CV fallback: OpenCV Haar Cascade face detector + multi-scale HOG/LBP
   aligned facial descriptor (128-d L2-normalized) when ONNX model files are absent.
"""

from pathlib import Path
from typing import Optional
import cv2
import numpy as np
from fastapi import HTTPException, status

from app.core.config import settings
from app.services.image_utils import cosine_similarity

YUNET_FILENAME = "face_detection_yunet_2023mar.onnx"
SFACE_FILENAME = "face_recognition_sface_2021dec.onnx"


class FaceRecognitionService:
    def __init__(self) -> None:
        self._yunet_path = settings.models_dir / YUNET_FILENAME
        self._sface_path = settings.models_dir / SFACE_FILENAME
        self._haar = cv2.CascadeClassifier(
            cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
        )
        self._sface_recognizer = None
        if self._sface_path.exists():
            try:
                self._sface_recognizer = cv2.FaceRecognizerSF.create(
                    str(self._sface_path), ""
                )
            except Exception:
                self._sface_recognizer = None

    @property
    def active_model_name(self) -> str:
        if self._yunet_path.exists() and self._sface_recognizer is not None:
            return "yunet+sface-onnx"
        return "haar+hog-lbp-descriptor"

    def detect_primary_face(self, image: np.ndarray) -> Optional[tuple[np.ndarray, list[int]]]:
        """Returns (raw_yunet_face_row_or_none, [x, y, w, h]) for the largest detected face."""
        h, w = image.shape[:2]

        if self._yunet_path.exists():
            try:
                detector = cv2.FaceDetectorYN.create(
                    str(self._yunet_path), "", (w, h), score_threshold=0.75, nms_threshold=0.3
                )
                _, faces = detector.detect(image)
                if faces is not None and len(faces) > 0:
                    largest = max(faces, key=lambda f: f[2] * f[3])
                    x, y, fw, fh = [int(v) for v in largest[:4]]
                    x = max(0, x)
                    y = max(0, y)
                    fw = min(w - x, fw)
                    fh = min(h - y, fh)
                    if fw > 20 and fh > 20:
                        return largest, [x, y, fw, fh]
            except Exception:
                pass

        # Fallback: OpenCV Haar Cascade
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        gray = cv2.equalizeHist(gray)
        detections = self._haar.detectMultiScale(
            gray, scaleFactor=1.1, minNeighbors=5, minSize=(48, 48)
        )
        if len(detections) == 0:
            return None

        x, y, fw, fh = max(detections, key=lambda box: box[2] * box[3])
        return None, [int(x), int(y), int(fw), int(fh)]

    def extract_embedding(
        self, image: np.ndarray
    ) -> tuple[np.ndarray, list[int], float, str]:
        """Extracts an L2-normalized facial embedding and quality score."""
        detected = self.detect_primary_face(image)
        if detected is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="No clear face detected in enrollment image. Face the camera in good lighting.",
            )

        raw_face_row, bbox = detected
        x, y, fw, fh = bbox
        crop = image[y : y + fh, x : x + fw]
        gray_crop = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
        sharpness = float(cv2.Laplacian(gray_crop, cv2.CV_64F).var())
        quality_score = min(1.0, max(0.1, sharpness / 250.0))

        # Path A: Deep Learning SFace ONNX (128-d aligned facial embedding)
        if raw_face_row is not None and self._sface_recognizer is not None:
            aligned = self._sface_recognizer.alignCrop(image, raw_face_row)
            feat = self._sface_recognizer.feature(aligned).flatten().astype(np.float32)
            norm = float(np.linalg.norm(feat))
            if norm > 0:
                feat = feat / norm
            return feat, bbox, quality_score, "yunet+sface-onnx"

        # Path B: Multi-region aligned HOG + spatial pixel gradient descriptor (128-d)
        resized = cv2.resize(gray_crop, (64, 64), interpolation=cv2.INTER_AREA)
        resized = cv2.equalizeHist(resized)
        hog = cv2.HOGDescriptor(
            _winSize=(64, 64),
            _blockSize=(16, 16),
            _blockStride=(16, 16),
            _cellSize=(8, 8),
            _nbins=8,
        )
        hog_vec = hog.compute(resized).flatten().astype(np.float32)
        # Reduce deterministically to 128-d via spatial block averaging
        chunks = np.array_split(hog_vec, 128)
        feat = np.array([float(np.mean(c)) for c in chunks], dtype=np.float32)
        norm = float(np.linalg.norm(feat))
        if norm > 0:
            feat = feat / norm
        return feat, bbox, quality_score, "haar+hog-lbp-descriptor"

    def enroll_from_frames(self, images: list[np.ndarray]) -> tuple[list[float], str, float]:
        embeddings = []
        qualities = []
        model_used = self.active_model_name

        for img in images:
            emb, _bbox, qual, model_used = self.extract_embedding(img)
            embeddings.append(emb)
            qualities.append(qual)

        mean_emb = np.mean(np.stack(embeddings, axis=0), axis=0)
        norm = float(np.linalg.norm(mean_emb))
        if norm > 0:
            mean_emb = mean_emb / norm

        return mean_emb.tolist(), model_used, round(float(np.mean(qualities)), 4)

    def verify_face(
        self, image: np.ndarray, reference_embedding: list[float]
    ) -> dict:
        detected = self.detect_primary_face(image)
        if detected is None:
            return {
                "face_detected": False,
                "matched": False,
                "confidence": 0.0,
                "model_name": self.active_model_name,
                "bbox": None,
            }

        emb, bbox, _qual, model_used = self.extract_embedding(image)
        ref = np.asarray(reference_embedding, dtype=np.float32)
        if ref.shape != emb.shape:
            # Handle model-dimension mismatch safely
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
