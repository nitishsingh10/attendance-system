"""Internal service-to-service HMAC authentication guard.

Ensures the ML service only accepts requests signed by the main Node.js backend,
preventing direct student or public access to biometric operations (Spec Section 9.2).
"""

import hmac
import hashlib
import time
from fastapi import Header, HTTPException, status
from app.core.config import settings


def verify_internal_request(
    x_ml_timestamp: str | None = Header(default=None),
    x_ml_signature: str | None = Header(default=None),
) -> None:
    if not x_ml_timestamp or not x_ml_signature:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing internal service authentication headers.",
        )

    try:
        ts_ms = int(x_ml_timestamp)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid internal authentication timestamp.",
        )

    now_ms = int(time.time() * 1000)
    if abs(now_ms - ts_ms) > settings.timestamp_skew_seconds * 1000:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Expired internal service authentication timestamp.",
        )

    expected = hmac.new(
        settings.ml_internal_secret.encode("utf-8"),
        x_ml_timestamp.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected, x_ml_signature):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid internal service signature.",
        )
