/**
 * @fileoverview Policy & Risk Assessment Layer (Spec Section 6).
 *
 * Evaluates independent signals without collapsing them into a single opaque score:
 * - QR challenge validity
 * - Cryptographic device signature validity
 * - Facial identity match & confidence
 * - Classroom environment match & confidence (contextual evidence)
 * - Liveness & anti-spoofing detection
 *
 * Outputs one of:
 * - 'approved': High-confidence pass on all required signals
 * - 'flagged': Inconclusive / borderline / environment mismatch -> routed to Faculty Review Queue
 * - 'retry_required': Recoverable capture issue (e.g. no face detected or severe motion blur)
 * - 'rejected': Hard security failure (replay, invalid signature, strong spoofing indicator)
 */

export const THRESHOLDS = {
  // OpenCV SFace official FR_COSINE same-person threshold is 0.363
  FACE_STRONG_MATCH: 0.44,
  FACE_BORDERLINE_MIN: 0.34,
  FACE_HARD_MISMATCH: 0.20,
  ENV_CONTEXT_MATCH: 0.52,
  LIVENESS_STRONG_PASS: 0.60,
  LIVENESS_HARD_SPOOF: 0.35,
};

/**
 * @param {object} signals
 * @param {boolean} signals.qrValid
 * @param {boolean} signals.deviceSignatureValid
 * @param {object} signals.mlResult Structured output from FastAPI ML pipeline
 * @param {boolean} signals.hasClassroomReference Whether classroom reference photos exist
 */
export function evaluateVerificationPolicy({
  qrValid,
  deviceSignatureValid,
  mlResult,
  hasClassroomReference,
  thresholds = THRESHOLDS,
}) {
  const t = {
    FACE_STRONG_MATCH: thresholds.faceStrongThreshold ?? thresholds.FACE_STRONG_MATCH ?? THRESHOLDS.FACE_STRONG_MATCH,
    FACE_BORDERLINE_MIN: thresholds.faceBorderlineThreshold ?? thresholds.FACE_BORDERLINE_MIN ?? THRESHOLDS.FACE_BORDERLINE_MIN,
    FACE_HARD_MISMATCH: thresholds.faceHardMismatchThreshold ?? thresholds.FACE_HARD_MISMATCH ?? THRESHOLDS.FACE_HARD_MISMATCH,
    ENV_CONTEXT_MATCH: thresholds.envContextThreshold ?? thresholds.ENV_CONTEXT_MATCH ?? THRESHOLDS.ENV_CONTEXT_MATCH,
    LIVENESS_STRONG_PASS: thresholds.livenessPassThreshold ?? thresholds.LIVENESS_STRONG_PASS ?? THRESHOLDS.LIVENESS_STRONG_PASS,
    LIVENESS_HARD_SPOOF: thresholds.LIVENESS_HARD_SPOOF ?? THRESHOLDS.LIVENESS_HARD_SPOOF,
  };
  const riskFlags = [];

  if (!qrValid) {
    return {
      decision: 'rejected',
      status: 'rejected',
      riskLevel: 'high',
      riskFlags: ['invalid_or_expired_qr_challenge'],
    };
  }

  if (!deviceSignatureValid) {
    return {
      decision: 'rejected',
      status: 'rejected',
      riskLevel: 'high',
      riskFlags: ['invalid_device_signature'],
    };
  }

  const face = mlResult?.face || {};
  const liveness = mlResult?.liveness || {};
  const environment = mlResult?.environment || {};

  // Recoverable capture errors (student can retry within session window)
  if (!face.face_detected) {
    return {
      decision: 'retry_required',
      status: 'pending',
      riskLevel: 'medium',
      riskFlags: ['no_face_detected_in_capture'],
      retryMessage: 'No clear face detected in frame. Center your face in good lighting and try again.',
    };
  }

  // Hard liveness spoof rejection
  if (liveness.score !== undefined && liveness.score < t.LIVENESS_HARD_SPOOF) {
    riskFlags.push('liveness_presentation_attack_suspected');
    return {
      decision: 'rejected',
      status: 'rejected',
      riskLevel: 'high',
      riskFlags: [...riskFlags, ...(liveness.flags || [])],
    };
  }

  // Evaluate Facial Identity
  const faceScore = Number(face.confidence ?? 0);
  if (faceScore < t.FACE_HARD_MISMATCH) {
    riskFlags.push('different_person_or_severe_mismatch');
    return {
      decision: 'rejected',
      status: 'rejected',
      riskLevel: 'high',
      riskFlags,
    };
  }

  const faceStrong = faceScore >= t.FACE_STRONG_MATCH;
  const faceBorderline = faceScore >= t.FACE_BORDERLINE_MIN && !faceStrong;

  if (!faceStrong && !faceBorderline) {
    riskFlags.push('low_facial_similarity');
  } else if (faceBorderline) {
    riskFlags.push('borderline_facial_similarity');
  }

  // Evaluate Liveness
  const livenessScore = Number(liveness.score ?? 0);
  const livenessStrong = Boolean(liveness.passed) && livenessScore >= t.LIVENESS_STRONG_PASS;
  if (!livenessStrong) {
    riskFlags.push('inconclusive_liveness_check');
    if (Array.isArray(liveness.flags)) {
      riskFlags.push(...liveness.flags);
    }
  }

  // Evaluate Classroom Environment (contextual evidence, fail closed when unconfigured)
  const envScore = Number(environment.confidence ?? 0);
  let envPassed = false;
  if (hasClassroomReference) {
    envPassed = envScore >= t.ENV_CONTEXT_MATCH;
    if (!envPassed) {
      riskFlags.push('classroom_environment_mismatch');
    }
  } else {
    riskFlags.push('classroom_reference_not_configured');
  }

  // Decision rules
  if (faceStrong && livenessStrong && envPassed) {
    return {
      decision: 'approved',
      status: 'approved',
      riskLevel: 'low',
      riskFlags,
    };
  }

  // Uncertain facial match, inconclusive liveness, or classroom mismatch goes to Faculty Review
  // per Spec Section 3.2 & 7 (never auto-reject borderline genuine students).
  const riskLevel = !faceStrong && !faceBorderline ? 'high' : 'medium';
  return {
    decision: 'flagged',
    status: 'flagged',
    riskLevel,
    riskFlags,
  };
}
