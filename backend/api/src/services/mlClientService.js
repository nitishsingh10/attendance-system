/**
 * @fileoverview Authenticated internal HTTP client for the Python FastAPI ML Service.
 * All requests carry a shared internal secret + timestamp so biometric operations
 * are strictly isolated from direct public or student access.
 */
import crypto from 'node:crypto';
import { env } from '../config/env.js';

function buildInternalHeaders(method, path, rawBody = '') {
  const timestamp = String(Date.now());
  const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const canonical = `${timestamp}:${method.toUpperCase()}:${path}:${bodyHash}`;
  const signature = crypto
    .createHmac('sha256', env.ML_INTERNAL_SECRET)
    .update(canonical)
    .digest('hex');

  return {
    'Content-Type': 'application/json',
    'X-ML-Timestamp': timestamp,
    'X-ML-Signature': signature,
  };
}

async function postToMl(path, body, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const rawBody = JSON.stringify(body);

  try {
    const res = await fetch(`${env.ML_SERVICE_URL}${path}`, {
      method: 'POST',
      headers: buildInternalHeaders('POST', path, rawBody),
      body: rawBody,
      signal: controller.signal,
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json.detail || `ML service error (${res.status})`);
      err.statusCode = res.status >= 400 && res.status < 500 ? res.status : 502;
      throw err;
    }
    return json;
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('ML service timed out during verification.');
      timeoutErr.statusCode = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Generates a facial embedding from enrollment frames (raw frames are never persisted).
 * @param {string[]} imagesBase64
 */
export async function enrollFaceEmbedding(imagesBase64) {
  return postToMl('/v1/face/enroll', { images_base64: imagesBase64 });
}

/**
 * Registers a classroom reference image into the ML service's classroom dataset.
 */
export async function enrollClassroomReference({ classroomId, imageBase64, angleLabel, lightingCondition }) {
  return postToMl('/v1/environment/enroll-classroom', {
    classroom_id: classroomId,
    image_base64: imageBase64,
    angle_label: angleLabel,
    lighting_condition: lightingCondition,
  });
}

/**
 * Deletes classroom reference embeddings from ML storage when classroom/reference is removed.
 */
export async function deleteClassroomReference({ classroomId, referenceId }) {
  return postToMl('/v1/environment/delete-reference', {
    classroom_id: classroomId,
    reference_id: referenceId,
  });
}

/**
 * Executes the combined independent verification pipeline:
 * 1. Facial identity match against decrypted reference embedding
 * 2. Passive + Active liveness & anti-spoofing analysis across frames
 * 3. Separate Classroom Environment verification (masking out the student's face)
 */
export async function runVerificationPipeline({
  framesBase64,
  referenceEmbedding,
  classroomId,
  livenessChallenge,
}) {
  return postToMl('/v1/pipeline/verify', {
    frames_base64: framesBase64,
    reference_embedding: referenceEmbedding,
    classroom_id: classroomId || null,
    liveness_challenge: livenessChallenge || null,
  });
}

/**
 * Checks ML service health status.
 */
export async function checkMlHealth() {
  const res = await fetch(`${env.ML_SERVICE_URL}/health`, {
    headers: buildInternalHeaders('GET', '/health', ''),
  });
  return res.json();
}
