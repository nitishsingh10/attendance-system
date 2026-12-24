"""Pydantic request and response schemas for the ML verification pipeline."""

from typing import Optional
from pydantic import BaseModel, Field


class FaceEnrollRequest(BaseModel):
    images_base64: list[str] = Field(..., min_length=1, max_length=5)


class FaceEnrollResponse(BaseModel):
    embedding: list[float]
    embedding_dim: int
    model_name: str
    quality_score: float


class FaceVerifyResult(BaseModel):
    face_detected: bool
    matched: bool
    confidence: float
    model_name: str
    bbox: Optional[list[int]] = None


class LivenessResult(BaseModel):
    passed: bool
    score: float
    challenge_requested: Optional[str] = None
    challenge_verified: bool
    flags: list[str] = Field(default_factory=list)
    metrics: dict[str, float] = Field(default_factory=dict)


class EnvironmentVerifyResult(BaseModel):
    evaluated: bool
    matched: bool
    confidence: float
    matched_angle: Optional[str] = None
    reference_count: int = 0


class ClassroomEnrollRequest(BaseModel):
    classroom_id: str
    image_base64: str
    angle_label: str
    lighting_condition: str = "normal"


class ClassroomEnrollResponse(BaseModel):
    reference_id: str
    classroom_id: str
    total_references: int
    descriptor_dim: int


class ClassroomDeleteRequest(BaseModel):
    classroom_id: str
    reference_id: str


class PipelineVerifyRequest(BaseModel):
    frames_base64: list[str] = Field(..., min_length=1, max_length=6)
    reference_embedding: list[float]
    classroom_id: Optional[str] = None
    liveness_challenge: Optional[str] = None


class PipelineVerifyResponse(BaseModel):
    face: FaceVerifyResult
    liveness: LivenessResult
    environment: EnvironmentVerifyResult
