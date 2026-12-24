"""Central configuration for the isolated Python FastAPI ML Service."""

from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    ml_host: str = "0.0.0.0"
    ml_port: int = 8000
    ml_internal_secret: str = "replace-with-shared-internal-ml-service-secret"
    ml_data_dir: Path = Path("./data")

    face_match_threshold: float = 0.58
    environment_match_threshold: float = 0.52
    liveness_pass_threshold: float = 0.60
    timestamp_skew_seconds: int = 120

    @property
    def models_dir(self) -> Path:
        path = self.ml_data_dir / "models"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def classrooms_dir(self) -> Path:
        path = self.ml_data_dir / "classrooms"
        path.mkdir(parents=True, exist_ok=True)
        return path


settings = Settings()
