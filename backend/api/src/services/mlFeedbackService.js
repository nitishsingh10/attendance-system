/**
 * @fileoverview Human-in-the-Loop Reinforcement Learning (RL) & Template Adaptation Service.
 *
 * When enabled by the Admin (`mlVerificationEnabled` && `mlSelfTrainingEnabled`):
 * 1. Logs faculty review decisions (`approved` / `rejected`) as reward signals in `ml_feedback_events`.
 * 2. Performs Exponential Moving Average (EMA) adaptation on the student's encrypted SFace embedding
 *    when faculty approves a sharp photo within safe drift bounds from their Day-1 baseline
 *    (handles beard growth, haircut changes, glasses, etc. without identity poisoning).
 * 3. Expands the classroom environment dataset with face-masked descriptors from approved in-class photos.
 * 4. Calibrates policy thresholds via reward-weighted optimization to reduce false accepts & false flags.
 */
import { eq, desc, sql, and } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  attendanceEvidence,
  biometricTemplates,
  classroomReferences,
  classrooms,
  mlFeedbackEvents,
  systemSettings,
} from '../db/schema.js';
import { env } from '../config/env.js';
import { decryptAESGCM, encryptAESGCM } from './cryptoService.js';
import { enrollClassroomReference, enrollFaceEmbedding } from './mlClientService.js';
import { DEFAULT_SYSTEM_SETTINGS, getSystemSettings } from './systemSettingsService.js';
import { logger } from '../utils/logger.js';

const EMA_ALPHA = 0.12;
const MIN_ADAPT_QUALITY = 0.40;
const MIN_BASELINE_ANCHOR_SIMILARITY = 0.28;
const MAX_ADAPTIVE_CLASSROOM_REFS = 25;

export function cosineSimilarityArrays(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function normalizeVector(vec) {
  let norm = 0;
  for (let i = 0; i < vec.length; i += 1) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm === 0) return vec;
  return vec.map((v) => v / norm);
}

/**
 * Computes RL reward from (model initial status -> faculty decision).
 */
export function computeRlReward(initialStatus, facultyDecision) {
  if (initialStatus === 'approved' && facultyDecision === 'rejected') return -2.0; // False Acceptance
  if ((initialStatus === 'flagged' || initialStatus === 'pending') && facultyDecision === 'approved') {
    return 1.0; // Borderline genuine recovered
  }
  if ((initialStatus === 'flagged' || initialStatus === 'pending') && facultyDecision === 'rejected') {
    return 1.0; // Suspicious attempt confirmed spoof
  }
  if (initialStatus === 'rejected' && facultyDecision === 'approved') return -1.0; // False Rejection
  if (initialStatus === 'approved' && facultyDecision === 'approved') return 0.2;
  return 0.5;
}

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, Number(val.toFixed(4))));
}

/**
 * Optimizes dynamic verification thresholds from accumulated faculty RL feedback.
 */
export async function calibrateThresholdsFromFeedback() {
  const settings = await getSystemSettings();
  const events = await db
    .select()
    .from(mlFeedbackEvents)
    .orderBy(desc(mlFeedbackEvents.createdAt))
    .limit(200);

  if (events.length === 0) {
    return { calibrated: false, reason: 'no_feedback_events', settings };
  }

  // Always compute offsets from clean baseline defaults so repeated calibrations stay idempotent
  let faceStrong = DEFAULT_SYSTEM_SETTINGS.faceStrongThreshold;
  let faceBorderline = DEFAULT_SYSTEM_SETTINGS.faceBorderlineThreshold;
  let envThreshold = DEFAULT_SYSTEM_SETTINGS.envContextThreshold;
  let livenessPass = DEFAULT_SYSTEM_SETTINGS.livenessPassThreshold;

  for (const ev of events) {
    if (ev.initialStatus === 'approved' && ev.facultyDecision === 'rejected') {
      // False acceptance: tighten thresholds safely
      faceStrong += 0.015;
      livenessPass += 0.015;
      if (ev.environmentConfidence !== null) envThreshold += 0.01;
    } else if (
      (ev.initialStatus === 'flagged' || ev.initialStatus === 'rejected') &&
      ev.facultyDecision === 'approved' &&
      ev.faceConfidence !== null
    ) {
      // Borderline genuine student approved by faculty: gently relax
      if (ev.faceConfidence >= 0.30) faceStrong -= 0.006;
      if (ev.livenessScore !== null && ev.livenessScore >= 0.50) livenessPass -= 0.005;
    }
  }

  faceStrong = clamp(faceStrong, 0.38, 0.58);
  faceBorderline = clamp(Math.min(faceBorderline, faceStrong - 0.06), 0.28, 0.44);
  envThreshold = clamp(envThreshold, 0.42, 0.68);
  livenessPass = clamp(livenessPass, 0.50, 0.76);

  const [updated] = await db
    .update(systemSettings)
    .set({
      faceStrongThreshold: faceStrong,
      faceBorderlineThreshold: faceBorderline,
      envContextThreshold: envThreshold,
      livenessPassThreshold: livenessPass,
      lastCalibratedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(systemSettings.id, 'global'))
    .returning();

  return { calibrated: true, eventsProcessed: events.length, settings: updated };
}

/**
 * Processes a faculty review decision inside the RL / Self-Training pipeline.
 * No-ops unless BOTH `mlVerificationEnabled` and `mlSelfTrainingEnabled` are active.
 */
export async function processFacultyFeedback({
  record,
  session,
  facultyDecision,
  facultyId,
  confirmInClassroom = false,
}) {
  try {
    const settings = await getSystemSettings();
    if (!settings.mlVerificationEnabled || !settings.mlSelfTrainingEnabled) {
      return { executed: false, reason: 'self_training_disabled' };
    }

    const existingEvent = await db.query.mlFeedbackEvents.findFirst({
      where: eq(mlFeedbackEvents.recordId, record.id),
    });

    if (existingEvent) {
      // Never re-adapt template/classroom on the exact same photo if faculty clicks repeatedly;
      // only update the recorded final decision & reward relative to original ML status.
      if (existingEvent.facultyDecision === facultyDecision) {
        return {
          executed: false,
          reason: 'duplicate_feedback_ignored',
          reward: existingEvent.reward,
        };
      }
      const updatedReward = computeRlReward(existingEvent.initialStatus, facultyDecision);
      await db
        .update(mlFeedbackEvents)
        .set({
          facultyDecision,
          reward: updatedReward,
        })
        .where(eq(mlFeedbackEvents.id, existingEvent.id));
      await calibrateThresholdsFromFeedback();
      return {
        executed: true,
        reward: updatedReward,
        templateUpdated: existingEvent.templateUpdated,
        classroomUpdated: existingEvent.classroomUpdated,
      };
    }

    const reward = computeRlReward(record.status, facultyDecision);
    let templateUpdated = false;
    let classroomUpdated = false;

    if (facultyDecision === 'approved') {
      const evidence = await db.query.attendanceEvidence.findFirst({
        where: eq(attendanceEvidence.recordId, record.id),
      });

      if (evidence && new Date(evidence.expiresAt) > new Date()) {
        const photoBase64 = decryptAESGCM(
          {
            ciphertext: evidence.encryptedImage,
            iv: evidence.iv,
            authTag: evidence.authTag,
          },
          env.EVIDENCE_ENCRYPTION_KEY
        );

        // 1. EMA Facial Template Adaptation (if student has a yunet+sface-onnx template)
        const biometric = await db.query.biometricTemplates.findFirst({
          where: eq(biometricTemplates.studentId, record.studentId),
        });

        if (biometric && biometric.modelName === 'yunet+sface-onnx') {
          try {
            const probeRes = await enrollFaceEmbedding([photoBase64]);
            if (probeRes.quality_score >= MIN_ADAPT_QUALITY) {
              const currentVec = JSON.parse(
                decryptAESGCM(
                  {
                    ciphertext: biometric.encryptedEmbedding,
                    iv: biometric.iv,
                    authTag: biometric.authTag,
                  },
                  env.BIOMETRIC_ENCRYPTION_KEY
                )
              );

              const baselineVec =
                biometric.encryptedBaselineEmbedding &&
                biometric.baselineIv &&
                biometric.baselineAuthTag
                  ? JSON.parse(
                      decryptAESGCM(
                        {
                          ciphertext: biometric.encryptedBaselineEmbedding,
                          iv: biometric.baselineIv,
                          authTag: biometric.baselineAuthTag,
                        },
                        env.BIOMETRIC_ENCRYPTION_KEY
                      )
                    )
                  : currentVec;

              const baselineSim = cosineSimilarityArrays(probeRes.embedding, baselineVec);
              if (baselineSim >= MIN_BASELINE_ANCHOR_SIMILARITY) {
                const blended = currentVec.map(
                  (v, idx) => (1 - EMA_ALPHA) * v + EMA_ALPHA * probeRes.embedding[idx]
                );
                const normalized = normalizeVector(blended);
                const enc = encryptAESGCM(
                  JSON.stringify(normalized),
                  env.BIOMETRIC_ENCRYPTION_KEY
                );

                await db
                  .update(biometricTemplates)
                  .set({
                    encryptedEmbedding: enc.ciphertext,
                    iv: enc.iv,
                    authTag: enc.authTag,
                    samplesCount: (biometric.samplesCount || 1) + 1,
                    updatedAt: new Date(),
                  })
                  .where(eq(biometricTemplates.studentId, record.studentId));
                templateUpdated = true;
              }
            }
          } catch (err) {
            logger.debug('Skipped EMA template adaptation for record', {
              recordId: record.id,
              reason: err.message,
            });
          }
        }

        // 2. Continual Classroom Environment Enrichment (explicitly opted-in by faculty only)
        if (confirmInClassroom && session?.classroomId) {
          try {
            const [adaptiveCountRow] = await db
              .select({ count: sql`count(*)::int` })
              .from(classroomReferences)
              .where(
                and(
                  eq(classroomReferences.classroomId, session.classroomId),
                  eq(classroomReferences.angleLabel, 'rl-approved')
                )
              );

            if ((adaptiveCountRow?.count ?? 0) < MAX_ADAPTIVE_CLASSROOM_REFS) {
              const mlEnv = await enrollClassroomReference({
                classroomId: session.classroomId,
                imageBase64: photoBase64,
                angleLabel: 'rl-approved',
                lightingCondition: 'adaptive',
              });

              await db.insert(classroomReferences).values({
                classroomId: session.classroomId,
                mlReferenceId: mlEnv.reference_id,
                angleLabel: 'rl-approved',
                lightingCondition: 'adaptive',
                uploadedBy: facultyId || null,
              });

              await db
                .update(classrooms)
                .set({
                  referencePhotoCount: mlEnv.total_references,
                  mlProfileReady: true,
                  updatedAt: new Date(),
                })
                .where(eq(classrooms.id, session.classroomId));

              classroomUpdated = true;
            }
          } catch (err) {
            logger.debug('Skipped classroom environment RL update', {
              classroomId: session.classroomId,
              reason: err.message,
            });
          }
        }
      }
    }

    await db.insert(mlFeedbackEvents).values({
      recordId: record.id,
      sessionId: record.sessionId,
      studentId: record.studentId,
      classroomId: session?.classroomId || null,
      initialStatus: record.status,
      facultyDecision,
      reward,
      faceConfidence: record.faceConfidence,
      environmentConfidence: record.environmentConfidence,
      livenessScore: record.livenessScore,
      templateUpdated,
      classroomUpdated,
    });

    // Periodically auto-calibrate thresholds every 5 feedback events
    const [totalRow] = await db.select({ count: sql`count(*)::int` }).from(mlFeedbackEvents);
    if ((totalRow?.count ?? 0) % 5 === 0) {
      await calibrateThresholdsFromFeedback();
    }

    return { executed: true, reward, templateUpdated, classroomUpdated };
  } catch (err) {
    logger.error('Failed to process RL faculty feedback', {
      recordId: record?.id,
      error: err.message,
    });
    return { executed: false, error: err.message };
  }
}
