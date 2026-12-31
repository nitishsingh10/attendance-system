"""Image decoding and preprocessing utilities for OpenCV."""

import base64
import binascii
import io
import cv2
import numpy as np
from PIL import Image, UnidentifiedImageError
from fastapi import HTTPException, status

MAX_IMAGE_BASE64_CHARS = 8_500_000
MAX_IMAGE_BYTES = 6_000_000
MAX_INPUT_PIXELS = 25_000_000
MAX_INPUT_DIMENSION = 6000
ALLOWED_IMAGE_FORMATS = {"JPEG", "PNG", "WEBP", "MPO"}


def decode_base64_image(image_b64: str) -> np.ndarray:
    """Decodes a base64 image string (with or without data URI prefix) into an OpenCV BGR array."""
    payload = image_b64.strip()
    if "," in payload and payload.startswith("data:"):
        payload = payload.split(",", 1)[1]

    if len(payload) > MAX_IMAGE_BASE64_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Image payload exceeds maximum allowed size.",
        )

    try:
        raw = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid base64 image payload: {exc}",
        ) from exc

    if len(raw) == 0 or len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image byte length is empty or exceeds limit.",
        )

    # Inspect header dimensions and format before OpenCV allocates full uncompressed buffers
    try:
        with Image.open(io.BytesIO(raw)) as pil_img:
            fmt = (pil_img.format or "").upper()
            pw, ph = pil_img.size
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid or unsupported image file: {exc}",
        ) from exc

    if fmt not in ALLOWED_IMAGE_FORMATS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported image format: {fmt or 'unknown'}",
        )
    if pw <= 0 or ph <= 0 or pw * ph > MAX_INPUT_PIXELS or max(pw, ph) > MAX_INPUT_DIMENSION:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image dimensions exceed maximum safe limits.",
        )

    arr = np.frombuffer(raw, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Could not decode image bytes.",
        )

    # Cap extreme dimensions while preserving aspect ratio for predictable latency
    h, w = img.shape[:2]
    max_dim = 1280
    if max(h, w) > max_dim:
        scale = max_dim / float(max(h, w))
        img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)

    return img


def cosine_similarity(vec_a: np.ndarray, vec_b: np.ndarray) -> float:
    """Computes normalized cosine similarity clamped to [0.0, 1.0] for scoring."""
    a = np.asarray(vec_a, dtype=np.float32)
    b = np.asarray(vec_b, dtype=np.float32)
    if a.shape != b.shape or a.size == 0:
        return 0.0
    norm_a = float(np.linalg.norm(a))
    norm_b = float(np.linalg.norm(b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    sim = float(np.dot(a, b) / (norm_a * norm_b))
    return max(0.0, min(1.0, sim))
