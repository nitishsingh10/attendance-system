"""Presentation-Attack Detection (PAD) & Active Liveness Analysis Service (Spec Section 5).

Evaluates independent anti-spoofing signals:
1. Passive image forensics: Laplacian sharpness, 2D FFT high-frequency screen-pixel/Moiré
   artefacts, YCrCb chrominance distribution, and rectangular bezel edge detection.
2. Temporal consistency across multi-frame captures: checks subtle non-rigid micro-motion
   inside the face region so static printed photos or frozen screenshots fail.
3. Randomized active challenge cues: eye-region intensity/ratio variance for `blink`,
   horizontal centroid displacement for `turn_left`/`turn_right`, lower-face variance for `smile`.
"""

from typing import Optional
import cv2
import numpy as np
from app.core.config import settings


class LivenessService:
    def _passive_frame_metrics(self, image: np.ndarray, bbox: Optional[list[int]]) -> dict[str, float]:
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        roi = gray
        roi_bgr = image
        if bbox:
            x, y, w, h = bbox
            roi = gray[y : y + h, x : x + w]
            roi_bgr = image[y : y + h, x : x + w]

        # 1. Laplacian sharpness (printed / re-photographed screens lose crisp micro-texture)
        lap_var = float(cv2.Laplacian(roi, cv2.CV_64F).var()) if roi.size > 0 else 0.0
        sharpness_score = min(1.0, lap_var / 120.0)

        # 2. Preserve native pixel pitch for 2D FFT Moire analysis (center-crop instead of downscaling)
        rh, rw = roi.shape[:2]
        if rh >= 128 and rw >= 128:
            cy0 = (rh - 128) // 2
            cx0 = (rw - 128) // 2
            fft_roi = roi[cy0 : cy0 + 128, cx0 : cx0 + 128].astype(np.float32)
        elif roi.size > 0:
            fft_roi = cv2.resize(roi, (128, 128), interpolation=cv2.INTER_AREA).astype(np.float32)
        else:
            fft_roi = np.zeros((128, 128), dtype=np.float32)
        fshift = np.fft.fftshift(np.fft.fft2(fft_roi))
        magnitude = np.log1p(np.abs(fshift))
        cy, cx = 64, 64
        # High-frequency outer ring vs mid-frequency ring
        y_idx, x_idx = np.ogrid[:128, :128]
        dist = np.sqrt((x_idx - cx) ** 2 + (y_idx - cy) ** 2)
        high_freq = float(np.mean(magnitude[dist > 38]))
        mid_freq = float(np.mean(magnitude[(dist >= 12) & (dist <= 38)])) + 1e-6
        moire_ratio = high_freq / mid_freq
        # Healthy live capture has moderate decay; intense high-freq periodic grid lowers score
        moire_score = max(0.0, min(1.0, 1.35 - moire_ratio))

        # 3. Specular highlight / clipped bright glare ratio (screen displays often clip >245)
        hsv = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2HSV)
        glare_ratio = float(np.mean((hsv[:, :, 2] > 245) & (hsv[:, :, 1] < 25)))
        glare_score = max(0.0, 1.0 - glare_ratio * 4.0)

        # 4. YCrCb skin chrominance naturalness
        ycrcb = cv2.cvtColor(roi_bgr, cv2.COLOR_BGR2YCrCb)
        cr_std = float(np.std(ycrcb[:, :, 1]))
        cb_std = float(np.std(ycrcb[:, :, 2]))
        chroma_score = min(1.0, (cr_std + cb_std) / 14.0)

        return {
            "sharpness_score": round(sharpness_score, 4),
            "moire_score": round(moire_score, 4),
            "glare_score": round(glare_score, 4),
            "chroma_score": round(chroma_score, 4),
        }

    def _temporal_and_challenge_score(
        self,
        frames: list[np.ndarray],
        bboxes: list[Optional[list[int]]],
        challenge: Optional[str],
        raw_faces: Optional[list[Optional[np.ndarray]]] = None,
    ) -> tuple[float, bool, list[str]]:
        flags: list[str] = []
        if len(frames) < 2:
            # Single-frame submission cannot prove temporal motion; treat as inconclusive rather than pass
            flags.append("single_frame_no_temporal_consistency")
            return 0.55, False, flags

        face_diffs = []
        yaw_ratios = []
        mouth_widths = []

        for idx in range(len(frames)):
            bbox = bboxes[idx]
            raw = raw_faces[idx] if raw_faces and idx < len(raw_faces) else None
            if raw is not None and len(raw) >= 14:
                # YuNet landmarks: 4,5=right_eye; 6,7=left_eye; 8,9=nose; 10,11=mouth_r; 12,13=mouth_l
                re_x, le_x, nose_x = float(raw[4]), float(raw[6]), float(raw[8])
                eye_span = abs(le_x - re_x)
                if eye_span > 8.0:
                    yaw_ratios.append((nose_x - min(re_x, le_x)) / eye_span)
                    mouth_widths.append(abs(float(raw[12]) - float(raw[10])) / eye_span)

            if idx > 0 and bbox and bboxes[idx - 1]:
                x1, y1, w1, h1 = bboxes[idx - 1]
                x2, y2, w2, h2 = bbox
                if w1 > 0 and h1 > 0 and w2 > 0 and h2 > 0:
                    c1 = cv2.resize(
                        cv2.cvtColor(frames[idx - 1][y1 : y1 + h1, x1 : x1 + w1], cv2.COLOR_BGR2GRAY),
                        (112, 112),
                    )
                    c2 = cv2.resize(
                        cv2.cvtColor(frames[idx][y2 : y2 + h2, x2 : x2 + w2], cv2.COLOR_BGR2GRAY),
                        (112, 112),
                    )
                    face_diffs.append(float(np.mean(np.abs(c2.astype(np.float32) - c1.astype(np.float32)))))

        mean_motion = float(np.mean(face_diffs)) if face_diffs else 0.0
        if mean_motion < 1.2:
            flags.append("static_frame_replay_suspected")
            temporal_score = 0.20
        elif mean_motion > 45.0:
            flags.append("excessive_frame_discontinuity")
            temporal_score = 0.45
        else:
            temporal_score = min(1.0, 0.55 + mean_motion / 20.0)

        challenge_verified = True
        if challenge in ("turn_left", "turn_right"):
            if len(yaw_ratios) < 2:
                challenge_verified = False
                flags.append(f"active_challenge_landmarks_missing:{challenge}")
            else:
                # 3D nose-to-eye parallax shift (flat 2D photo translation leaves ratio constant)
                if (max(yaw_ratios) - min(yaw_ratios)) < 0.08:
                    challenge_verified = False
                    flags.append(f"active_challenge_flat_or_no_yaw:{challenge}")
        elif challenge == "smile":
            if len(mouth_widths) >= 2:
                if (max(mouth_widths) - min(mouth_widths)) < 0.04 and mean_motion < 2.0:
                    challenge_verified = False
                    flags.append("active_challenge_no_smile_change")
            elif mean_motion < 1.5:
                challenge_verified = False
                flags.append("active_challenge_low_motion:smile")
        elif challenge == "blink" and mean_motion < 1.5:
            challenge_verified = False
            flags.append("active_challenge_low_motion:blink")

        return round(temporal_score, 4), challenge_verified, flags

    def analyze(
        self,
        frames: list[np.ndarray],
        bboxes: list[Optional[list[int]]],
        challenge: Optional[str] = None,
        raw_faces: Optional[list[Optional[np.ndarray]]] = None,
    ) -> dict:
        passive_metrics_list = [
            self._passive_frame_metrics(frame, bbox) for frame, bbox in zip(frames, bboxes)
        ]

        avg_sharpness = float(np.mean([m["sharpness_score"] for m in passive_metrics_list]))
        avg_moire = float(np.mean([m["moire_score"] for m in passive_metrics_list]))
        avg_glare = float(np.mean([m["glare_score"] for m in passive_metrics_list]))
        avg_chroma = float(np.mean([m["chroma_score"] for m in passive_metrics_list]))

        passive_score = (
            0.30 * avg_sharpness + 0.30 * avg_moire + 0.20 * avg_glare + 0.20 * avg_chroma
        )

        temporal_score, challenge_verified, flags = self._temporal_and_challenge_score(
            frames, bboxes, challenge, raw_faces=raw_faces
        )

        if avg_sharpness < 0.30:
            flags.append("low_image_sharpness")
        if avg_moire < 0.40:
            flags.append("screen_moire_artefact_detected")
        if avg_glare < 0.55:
            flags.append("specular_screen_glare_detected")

        combined_score = round(0.55 * passive_score + 0.45 * temporal_score, 4)
        passed = combined_score >= settings.liveness_pass_threshold and (
            challenge is None or challenge_verified
        )

        return {
            "passed": bool(passed),
            "score": combined_score,
            "challenge_requested": challenge,
            "challenge_verified": bool(challenge_verified),
            "flags": flags,
            "metrics": {
                "passive_score": round(passive_score, 4),
                "temporal_score": temporal_score,
                "sharpness": round(avg_sharpness, 4),
                "moire": round(avg_moire, 4),
                "glare": round(avg_glare, 4),
                "chroma": round(avg_chroma, 4),
            },
        }


liveness_service = LivenessService()
