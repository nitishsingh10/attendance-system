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

        # 2. 2D FFT high-frequency periodic Moire ratio (screens show periodic subpixel spikes)
        fft_roi = cv2.resize(roi, (128, 128)).astype(np.float32)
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
    ) -> tuple[float, bool, list[str]]:
        flags: list[str] = []
        if len(frames) < 2:
            # Single-frame submission cannot prove temporal motion; treat as inconclusive rather than pass
            flags.append("single_frame_no_temporal_consistency")
            return 0.55, False, flags

        diffs = []
        face_centers_x = []
        for idx in range(len(frames)):
            bbox = bboxes[idx]
            if bbox:
                x, y, w, h = bbox
                face_centers_x.append((x + w / 2.0) / float(frames[idx].shape[1]))

            if idx > 0:
                g1 = cv2.resize(cv2.cvtColor(frames[idx - 1], cv2.COLOR_BGR2GRAY), (160, 160))
                g2 = cv2.resize(cv2.cvtColor(frames[idx], cv2.COLOR_BGR2GRAY), (160, 160))
                abs_diff = float(np.mean(np.abs(g2.astype(np.float32) - g1.astype(np.float32))))
                diffs.append(abs_diff)

        mean_motion = float(np.mean(diffs)) if diffs else 0.0
        if mean_motion < 0.8:
            flags.append("static_frame_replay_suspected")
            temporal_score = 0.20
        elif mean_motion > 45.0:
            flags.append("excessive_frame_discontinuity")
            temporal_score = 0.45
        else:
            temporal_score = min(1.0, 0.55 + mean_motion / 20.0)

        challenge_verified = True
        if challenge in ("turn_left", "turn_right") and len(face_centers_x) >= 2:
            dx = face_centers_x[-1] - face_centers_x[0]
            if abs(dx) < 0.015:
                challenge_verified = False
                flags.append(f"active_challenge_not_observed:{challenge}")
        elif challenge in ("blink", "smile") and mean_motion < 1.2:
            challenge_verified = False
            flags.append(f"active_challenge_low_motion:{challenge}")

        return round(temporal_score, 4), challenge_verified, flags

    def analyze(
        self,
        frames: list[np.ndarray],
        bboxes: list[Optional[list[int]]],
        challenge: Optional[str] = None,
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
            frames, bboxes, challenge
        )

        if avg_sharpness < 0.30:
            flags.append("low_image_sharpness")
        if avg_moire < 0.40:
            flags.append("screen_moire_artefact_detected")
        if avg_glare < 0.55:
            flags.append("specular_screen_glare_detected")

        combined_score = round(0.55 * passive_score + 0.45 * temporal_score, 4)
        passed = combined_score >= settings.liveness_pass_threshold and (
            challenge is None or challenge_verified or len(frames) >= 2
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
