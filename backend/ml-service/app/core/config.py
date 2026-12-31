"""Central configuration for the isolated Python FastAPI ML Service."""

from pathlib import Path
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_PLACEHOLDER_SECRET = "replace-with-shared-internal-ml-service-secret"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    ml_env: str = "development"
    ml_host: str = "0.0.0.0"
    ml_port: int = 8000
    ml_internal_secret: str = ""
    ml_data_dir: Path = Path("./data")
    ml_models_dir: Path | None = None
    max_concurrent_verifications: int = 2

    # Calibrated for OpenCV SFace (official FR_COSINE same-person threshold = 0.363)
    face_match_threshold: float = 0.40
    environment_match_threshold: float = 0.52
    liveness_pass_threshold: float = 0.60
    timestamp_skew_seconds: int = 120

    @model_validator(mode="after")
    def validate_internal_secret(self) -> "Settings":
        secret = (self.ml_internal_secret or "").strip()
        if not secret or secret == _PLACEHOLDER_SECRET or len(secret) < 16:
            raise ValueError(
                "ML_INTERNAL_SECRET must be set to a strong secret (>= 16 chars) and must not use the placeholder value."
            )
        return self

    @property
    def models_dir(self) -> Path:
        if self.ml_models_dir is not None:
            self.ml_models_dir.mkdir(parents=True, exist_ok=True)
            return self.ml_models_dir
        pretrained = Path("/app/pretrained_models")
        if pretrained.exists():
            return pretrained
        path = self.ml_data_dir / "models"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def classrooms_dir(self) -> Path:
        path = self.ml_data_dir / "classrooms"
        path.mkdir(parents=True, exist_ok=True)
        return path


settings = Settings()
