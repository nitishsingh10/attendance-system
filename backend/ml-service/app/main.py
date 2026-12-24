"""FastAPI entry point for the isolated ML & Computer Vision Service."""

from fastapi import Depends, FastAPI
from app.core.security import verify_internal_request
from app.models.schemas import (
    FaceEnrollRequest,
    FaceEnrollResponse,
    ClassroomEnrollRequest,
    ClassroomEnrollResponse,
    ClassroomDeleteRequest,
    PipelineVerifyRequest,
    PipelineVerifyResponse,
)
from app.services.image_utils import decode_base64_image
from app.services.face_service import face_service
from app.services.liveness_service import liveness_service
from app.services.environment_service import environment_service

app = FastAPI(
    title="PW Attendance ML Verification Service",
    version="1.0.0",
    description="Isolated internal service for facial embeddings, liveness detection, and classroom environment matching.",
)


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "face_model": face_service.active_model_name,
    }


@app.post(
    "/v1/face/enroll",
    response_model=FaceEnrollResponse,
    dependencies=[Depends(verify_internal_request)],
)
def enroll_face(req: FaceEnrollRequest) -> FaceEnrollResponse:
    images = [decode_base64_image(b64) for b64 in req.images_base64]
    embedding, model_name, quality_score = face_service.enroll_from_frames(images)
    return FaceEnrollResponse(
        embedding=embedding,
        embedding_dim=len(embedding),
        model_name=model_name,
        quality_score=quality_score,
    )


@app.post(
    "/v1/environment/enroll-classroom",
    response_model=ClassroomEnrollResponse,
    dependencies=[Depends(verify_internal_request)],
)
def enroll_classroom(req: ClassroomEnrollRequest) -> ClassroomEnrollResponse:
    image = decode_base64_image(req.image_base64)
    res = environment_service.enroll_classroom_reference(
        classroom_id=req.classroom_id,
        image=image,
        angle_label=req.angle_label,
        lighting_condition=req.lighting_condition,
    )
    return ClassroomEnrollResponse(**res)


@app.post(
    "/v1/environment/delete-reference",
    dependencies=[Depends(verify_internal_request)],
)
def delete_classroom_ref(req: ClassroomDeleteRequest) -> dict:
    remaining = environment_service.delete_classroom_reference(
        req.classroom_id, req.reference_id
    )
    return {"remaining": remaining}


@app.post(
    "/v1/pipeline/verify",
    response_model=PipelineVerifyResponse,
    dependencies=[Depends(verify_internal_request)],
)
def verify_pipeline(req: PipelineVerifyRequest) -> PipelineVerifyResponse:
    frames = [decode_base64_image(b64) for b64 in req.frames_base64]

    # Detect faces across all frames for temporal liveness, verify identity on clearest frame
    bboxes = []
    for frame in frames:
        detected = face_service.detect_primary_face(frame)
        bboxes.append(detected[1] if detected else None)

    # Choose first frame with detected face (or frame 0)
    primary_idx = next((i for i, b in enumerate(bboxes) if b is not None), 0)
    primary_frame = frames[primary_idx]
    primary_bbox = bboxes[primary_idx]

    face_result = face_service.verify_face(primary_frame, req.reference_embedding)
    liveness_result = liveness_service.analyze(
        frames, bboxes, challenge=req.liveness_challenge
    )
    env_result = environment_service.verify_environment(
        primary_frame, classroom_id=req.classroom_id, face_bbox=primary_bbox
    )

    return PipelineVerifyResponse(
        face=face_result,
        liveness=liveness_result,
        environment=env_result,
    )
