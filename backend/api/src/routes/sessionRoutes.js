/**
 * @fileoverview Attendance Session & Stable-QR Rotating Challenge Routes.
 *
 * Implements the Stable-QR / Rotating-Key architecture:
 * - Teacher activates an attendance session for a batch-subject and classroom.
 * - QR payload is `pwatt://session/<sessionPublicCode>`, which remains constant so
 *   the displayed QR code image never flickers or changes pixels.
 * - Cryptographic challenge keys rotate every `keyRotationSeconds` in Redis.
 * - Mobile clients scan the QR and immediately request a single-use server-signed
 *   challenge tied to the current rotating key epoch and a randomized active liveness prompt.
 */
import crypto from 'node:crypto';
import express from 'express';
import { eq, and, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import {
  attendanceSessions,
  attendanceRecords,
  batchSubjects,
  batches,
  subjects,
  classrooms,
  calendarEvents,
  students,
  devices,
  users,
} from '../db/schema.js';
import {
  authenticate,
  requireRole,
  requireRegistrationCompleted,
  extractAuthToken,
} from '../middleware/auth.js';
import { logger } from '../utils/logger.js';
import { verifyAppToken } from '../services/cryptoService.js';
import { getSystemSettings } from '../services/systemSettingsService.js';
import { evaluateGeofence } from '../services/geofenceService.js';
import { generateUltrasonicFrame, verifyUltrasonicCode } from '../services/ultrasonicService.js';
import {
  getOrRotateSessionKey,
  issueAttendanceChallenge,
  isSessionAttemptLocked,
  generateRotatingQrFrame,
  verifyRotatingQrToken,
  redis,
} from '../services/redisService.js';
import { logAudit } from '../services/auditService.js';
import { env } from '../config/env.js';

const router = express.Router();
const activeSseStreamsByTeacher = new Map();
const MAX_SSE_STREAMS_PER_TEACHER = 5;

/**
 * Helper to fetch full class metadata for a session and auto-expire if past expiresAt.
 */
async function loadAndRefreshSession(whereCondition) {
  const rows = await db
    .select({
      id: attendanceSessions.id,
      sessionPublicCode: attendanceSessions.sessionPublicCode,
      batchSubjectId: attendanceSessions.batchSubjectId,
      teacherId: attendanceSessions.teacherId,
      classroomId: attendanceSessions.classroomId,
      durationSeconds: attendanceSessions.durationSeconds,
      keyRotationSeconds: attendanceSessions.keyRotationSeconds,
      status: attendanceSessions.status,
      startedAt: attendanceSessions.startedAt,
      expiresAt: attendanceSessions.expiresAt,
      endedAt: attendanceSessions.endedAt,
      batchId: batches.id,
      batchCode: batches.code,
      batchName: batches.name,
      subjectCode: subjects.code,
      subjectName: subjects.name,
      classroomCode: classrooms.code,
      classroomName: classrooms.name,
    })
    .from(attendanceSessions)
    .innerJoin(batchSubjects, eq(attendanceSessions.batchSubjectId, batchSubjects.id))
    .innerJoin(batches, eq(batchSubjects.batchId, batches.id))
    .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
    .leftJoin(classrooms, eq(attendanceSessions.classroomId, classrooms.id))
    .where(whereCondition)
    .limit(1);

  const session = rows[0];
  if (!session) return null;

  if (session.status === 'active' && new Date(session.expiresAt).getTime() <= Date.now()) {
    await db
      .update(attendanceSessions)
      .set({ status: 'ended', endedAt: new Date(session.expiresAt) })
      .where(eq(attendanceSessions.id, session.id));
    session.status = 'ended';
    session.endedAt = session.expiresAt;
  }

  return session;
}

/**
 * POST /api/v1/sessions
 * Teacher starts a live attendance session.
 */
router.post('/', authenticate, requireRole('teacher'), async (req, res, next) => {
  try {
    const body = z
      .object({
        batchSubjectId: z.string().uuid(),
        classroomId: z.string().uuid().optional().nullable(),
        calendarEventId: z.string().uuid().optional().nullable(),
        durationSeconds: z.coerce.number().int().min(30).max(3600).default(180),
        keyRotationSeconds: z.coerce
          .number()
          .int()
          .min(3)
          .max(60)
          .default(env.QR_KEY_ROTATION_SECONDS),
      })
      .parse(req.body);

    const allocation = await db.query.batchSubjects.findFirst({
      where: and(
        eq(batchSubjects.id, body.batchSubjectId),
        eq(batchSubjects.teacherId, req.user.id),
        eq(batchSubjects.isActive, true)
      ),
    });

    if (!allocation) {
      return res.status(403).json({
        error: 'You are not assigned to this batch-subject allocation.',
      });
    }

    if (body.classroomId) {
      const room = await db.query.classrooms.findFirst({
        where: eq(classrooms.id, body.classroomId),
      });
      if (!room) {
        return res.status(404).json({ error: 'Selected classroom does not exist.' });
      }
    }

    if (body.calendarEventId) {
      const calEv = await db.query.calendarEvents.findFirst({
        where: and(
          eq(calendarEvents.id, body.calendarEventId),
          eq(calendarEvents.teacherId, req.user.id)
        ),
      });
      if (!calEv) {
        return res.status(404).json({ error: 'Referenced calendar event not found.' });
      }
    }

    const sessionPublicCode = `SESS-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + body.durationSeconds * 1000);

    const [created] = await db
      .insert(attendanceSessions)
      .values({
        sessionPublicCode,
        batchSubjectId: body.batchSubjectId,
        teacherId: req.user.id,
        classroomId: body.classroomId || null,
        calendarEventId: body.calendarEventId || null,
        durationSeconds: body.durationSeconds,
        keyRotationSeconds: body.keyRotationSeconds,
        status: 'active',
        startedAt,
        expiresAt,
      })
      .returning();

    // Prime the initial rotating cryptographic Redis key, 1s QR frame (if enabled), & 3s ultrasonic frame
    const settings = await getSystemSettings();
    const keyInfo = await getOrRotateSessionKey(created.id, created.keyRotationSeconds);
    const fullSession = await loadAndRefreshSession(eq(attendanceSessions.id, created.id));
    const qrPayload = settings.rotatingQrRequired
      ? generateRotatingQrFrame(fullSession.id, fullSession.sessionPublicCode).qrPayload
      : `pwatt://session/${fullSession.sessionPublicCode}`;
    const ultrasonicFrame = generateUltrasonicFrame(fullSession.id);

    await logAudit({
      actorId: req.user.id,
      actorRole: 'teacher',
      action: 'TEACHER_STARTED_SESSION',
      entityType: 'attendance_session',
      entityId: created.id,
      metadata: {
        sessionPublicCode,
        batchSubjectId: body.batchSubjectId,
        durationSeconds: body.durationSeconds,
      },
      req,
    });

    res.status(201).json({
      session: fullSession,
      qrPayload,
      rotatingQrRequired: Boolean(settings.rotatingQrRequired),
      ultrasonic: {
        packetDigits: ultrasonicFrame.packetDigits,
        freqs: ultrasonicFrame.freqs,
        slot: ultrasonicFrame.slot,
        slotMs: ultrasonicFrame.slotMs,
      },
      keyRotation: {
        epoch: keyInfo.epoch,
        secondsUntilRotation: keyInfo.secondsUntilRotation,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/sessions/:code/qr-state
 * Returns minimal class info, countdown timer, and rotating key epoch for Teacher's QR screen.
 */
router.get('/:code/qr-state', authenticate, requireRole('teacher'), async (req, res, next) => {
  try {
    const code = req.params.code.trim();
    const session = await loadAndRefreshSession(eq(attendanceSessions.sessionPublicCode, code));
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.teacherId !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const settings = await getSystemSettings();
    const remainingSeconds = Math.max(
      0,
      Math.ceil((new Date(session.expiresAt).getTime() - Date.now()) / 1000)
    );
    const keyInfo =
      session.status === 'active'
        ? await getOrRotateSessionKey(session.id, session.keyRotationSeconds)
        : null;
    const activeQrPayload =
      session.status === 'active'
        ? settings.rotatingQrRequired
          ? generateRotatingQrFrame(session.id, session.sessionPublicCode).qrPayload
          : `pwatt://session/${session.sessionPublicCode}`
        : null;
    const ultrasonicFrame =
      session.status === 'active' ? generateUltrasonicFrame(session.id) : null;

    const [submissionStats] = await db
      .select({ count: sql`count(*)::int` })
      .from(attendanceRecords)
      .where(eq(attendanceRecords.sessionId, session.id));

    res.json({
      session: {
        id: session.id,
        sessionPublicCode: session.sessionPublicCode,
        status: session.status,
        subjectCode: session.subjectCode,
        subjectName: session.subjectName,
        batchCode: session.batchCode,
        batchName: session.batchName,
        classroomCode: session.classroomCode,
        classroomName: session.classroomName,
        startedAt: session.startedAt,
        expiresAt: session.expiresAt,
        remainingSeconds,
        durationSeconds: session.durationSeconds,
      },
      qrPayload: activeQrPayload,
      rotatingQrRequired: Boolean(settings.rotatingQrRequired),
      ultrasonic: ultrasonicFrame
        ? {
            packetDigits: ultrasonicFrame.packetDigits,
            freqs: ultrasonicFrame.freqs,
            slot: ultrasonicFrame.slot,
            slotMs: ultrasonicFrame.slotMs,
          }
        : null,
      keyRotation: keyInfo
        ? {
            epoch: keyInfo.epoch,
            secondsUntilRotation: keyInfo.secondsUntilRotation,
          }
        : null,
      submissionsCount: submissionStats?.count ?? 0,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/sessions/:code/qr-stream
 * Server-Sent Events (SSE) stream pushing live countdown timer & rotating key epoch heartbeat.
 * Keeps the QR code matrix image completely static while notifying the screen of key rotation.
 */
router.get('/:code/qr-stream', async (req, res) => {
  try {
    const rawToken = extractAuthToken(req);
    if (!rawToken) return res.status(401).json({ error: 'Authentication required' });

    const payload = await verifyAppToken(rawToken);
    if (payload.role !== 'teacher') return res.status(403).json({ error: 'Forbidden' });

    const teacherUser = await db.query.users.findFirst({
      where: eq(users.id, payload.sub),
    });
    if (
      !teacherUser ||
      !teacherUser.isActive ||
      teacherUser.role !== 'teacher' ||
      (payload.tv ?? 1) !== teacherUser.tokenVersion
    ) {
      return res.status(401).json({ error: 'Account is inactive, revoked, or unauthorized' });
    }

    const session = await loadAndRefreshSession(
      eq(attendanceSessions.sessionPublicCode, req.params.code.trim())
    );
    if (!session || session.teacherId !== teacherUser.id) {
      return res.status(404).json({ error: 'Session not found' });
    }

    const currentStreams = activeSseStreamsByTeacher.get(teacherUser.id) || 0;
    if (currentStreams >= MAX_SSE_STREAMS_PER_TEACHER) {
      return res.status(429).json({ error: 'Too many open live QR streams for this account.' });
    }
    activeSseStreamsByTeacher.set(teacherUser.id, currentStreams + 1);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let closed = false;
    let timerId = null;
    let tickCount = 0;
    let cachedSessionStatus = session.status;
    let cachedExpiresAtMs = new Date(session.expiresAt).getTime();
    let cachedSubmissionsCount = 0;
    let cachedKeyInfo = null;

    const cleanupStream = () => {
      if (closed) return;
      closed = true;
      if (timerId) clearTimeout(timerId);
      const count = activeSseStreamsByTeacher.get(teacherUser.id) || 1;
      if (count <= 1) activeSseStreamsByTeacher.delete(teacherUser.id);
      else activeSseStreamsByTeacher.set(teacherUser.id, count - 1);
    };

    const pushState = async () => {
      if (closed) return;
      try {
        const nowMs = Date.now();
        const remainingSeconds = Math.max(0, Math.ceil((cachedExpiresAtMs - nowMs) / 1000));
        const endedSignal = await redis.get(`session:ended:${session.id}`).catch(() => null);
        // Refresh DB status & submission count every 5 ticks (5s), when timer hits 0, or on immediate end signal
        if (tickCount % 5 === 0 || remainingSeconds === 0 || endedSignal) {
          const current = await loadAndRefreshSession(eq(attendanceSessions.id, session.id));
          if (!current || closed) {
            cleanupStream();
            res.end();
            return;
          }
          cachedSessionStatus = current.status;
          cachedExpiresAtMs = new Date(current.expiresAt).getTime();
          const [stats] = await db
            .select({ count: sql`count(*)::int` })
            .from(attendanceRecords)
            .where(eq(attendanceRecords.sessionId, current.id));
          cachedSubmissionsCount = stats?.count ?? 0;
        }

        const effectiveRemaining = Math.max(0, Math.ceil((cachedExpiresAtMs - nowMs) / 1000));
        if (cachedSessionStatus === 'active' && (!cachedKeyInfo || cachedKeyInfo.secondsUntilRotation <= 1 || tickCount % 5 === 0)) {
          cachedKeyInfo = await getOrRotateSessionKey(session.id, session.keyRotationSeconds);
        } else if (cachedKeyInfo) {
          cachedKeyInfo = {
            ...cachedKeyInfo,
            secondsUntilRotation: Math.max(1, cachedKeyInfo.secondsUntilRotation - 1),
          };
        }

        const settings = await getSystemSettings();
        const activeQrPayload =
          cachedSessionStatus === 'active'
            ? settings.rotatingQrRequired
              ? generateRotatingQrFrame(session.id, session.sessionPublicCode, nowMs).qrPayload
              : `pwatt://session/${session.sessionPublicCode}`
            : null;
        const ultrasonicFrame =
          cachedSessionStatus === 'active' ? generateUltrasonicFrame(session.id, nowMs) : null;

        if (closed) return;
        res.write(
          `data: ${JSON.stringify({
            status: cachedSessionStatus,
            remainingSeconds: effectiveRemaining,
            qrPayload: activeQrPayload,
            rotatingQrRequired: Boolean(settings.rotatingQrRequired),
            ultrasonic: ultrasonicFrame
              ? {
                  packetDigits: ultrasonicFrame.packetDigits,
                  freqs: ultrasonicFrame.freqs,
                  slot: ultrasonicFrame.slot,
                  slotMs: ultrasonicFrame.slotMs,
                }
              : null,
            keyEpoch: cachedKeyInfo?.epoch ?? null,
            secondsUntilRotation: cachedKeyInfo?.secondsUntilRotation ?? 0,
            submissionsCount: cachedSubmissionsCount,
          })}\n\n`
        );

        tickCount += 1;

        if (cachedSessionStatus !== 'active') {
          cleanupStream();
          res.end();
          return;
        }

        // Align next tick to ~25ms past the next 1-second boundary so each QR frame gets its full scan window
        const msToNextSlot = 1000 - (Date.now() % 1000) + 25;
        timerId = setTimeout(() => {
          pushState().catch((err) => {
            logger.warn('SSE pushState failure', { error: err.message });
            cleanupStream();
            res.end();
          });
        }, msToNextSlot);
      } catch (err) {
        logger.warn('SSE pushState error', { error: err.message });
        cleanupStream();
        res.end();
      }
    };

    req.on('close', cleanupStream);
    await pushState();
  } catch {
    res.status(401).end();
  }
});

/**
 * POST /api/v1/sessions/:id/end
 * Teacher manually closes an active attendance session early.
 */
router.post('/:id/end', authenticate, requireRole('teacher'), async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const session = await db.query.attendanceSessions.findFirst({
      where: and(eq(attendanceSessions.id, id), eq(attendanceSessions.teacherId, req.user.id)),
    });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const [updated] = await db
      .update(attendanceSessions)
      .set({ status: 'ended', endedAt: new Date() })
      .where(eq(attendanceSessions.id, id))
      .returning();

    // Notify any active SSE projector stream immediately (< 1s)
    await redis.set(`session:ended:${id}`, '1', 'EX', 60).catch(() => null);

    await logAudit({
      actorId: req.user.id,
      actorRole: 'teacher',
      action: 'TEACHER_ENDED_SESSION',
      entityType: 'attendance_session',
      entityId: id,
      req,
    });

    res.json({ session: updated });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/sessions/:code/challenge
 * Student Mobile App scans the stable QR (`pwatt://session/<code_>`) and requests
 * a short-lived, single-use, server-signed cryptographic challenge bound to:
 * - Current active rotating Redis key epoch
 * - Student's registered active device
 * - Randomized active liveness prompt
 */
router.post(
  '/:code/challenge',
  authenticate,
  requireRole('student'),
  requireRegistrationCompleted,
  async (req, res, next) => {
    try {
      const clientPlatform = req.headers['x-client-platform'];
      if (clientPlatform !== 'mobile-app' || req.authClientType !== 'mobile') {
        return res.status(403).json({
          error: 'Attendance challenges can only be requested from a mobile-authenticated Student App.',
        });
      }

      const body = z
        .object({
          deviceId: z.string().uuid(),
          qrToken: z.string().min(4).max(64).optional().nullable(),
          deviceFingerprint: z.string().min(4).max(200).optional(),
          location: z
            .object({
              latitude: z.number().min(-90).max(90),
              longitude: z.number().min(-180).max(180),
              accuracyMeters: z.number().min(0).max(5000).optional().default(50),
              isMocked: z.boolean().optional().default(false),
              capturedAt: z.number().int(),
            })
            .optional()
            .nullable(),
          ultrasonicToken: z.string().max(16).optional().nullable(),
          ultrasonicConfidence: z.number().min(0).max(100).optional().nullable(),
          deviceIntegrity: z
            .object({
              isPhysicalDevice: z.boolean(),
              isRooted: z.boolean(),
              applicationId: z.string().optional().nullable(),
            })
            .optional(),
        })
        .parse(req.body);
      const code = req.params.code.trim();

      if (body.deviceIntegrity?.isRooted) {
        return res.status(403).json({
          error: 'Attendance cannot be marked on a rooted or jailbroken device.',
          code: 'DEVICE_COMPROMISED',
        });
      }
      if (body.deviceIntegrity && body.deviceIntegrity.isPhysicalDevice === false) {
        return res.status(403).json({
          error: 'Emulators and simulators are blocked from marking attendance.',
          code: 'EMULATOR_BLOCKED',
        });
      }

      const session = await loadAndRefreshSession(eq(attendanceSessions.sessionPublicCode, code));
      if (!session) return res.status(404).json({ error: 'Attendance session not found.' });
      if (session.status !== 'active') {
        return res.status(410).json({ error: 'This attendance session has already ended.' });
      }

      const settings = await getSystemSettings();

      // Enforce strict sub-2s rotating QR credential when enabled by Admin
      if (settings.rotatingQrRequired || body.qrToken) {
        if (!body.qrToken) {
          return res.status(401).json({
            error: 'Live rotating QR credential is required. Rescan the live classroom screen.',
            code: 'QR_TOKEN_REQUIRED',
          });
        }
        const qrCheck = verifyRotatingQrToken(session.id, body.qrToken);
        if (!qrCheck.valid) {
          const status = qrCheck.reason === 'qr_token_expired' ? 410 : 401;
          return res.status(status).json({
            error:
              qrCheck.reason === 'qr_token_expired'
                ? 'QR credential expired. Scan the live screen.'
                : 'Invalid QR credential.',
            code: qrCheck.reason === 'qr_token_expired' ? 'QR_TOKEN_EXPIRED' : 'QR_TOKEN_INVALID',
          });
        }
      }

      if (await isSessionAttemptLocked(session.id, req.user.id)) {
        return res.status(429).json({
          error:
            'Too many failed verification attempts for this session. Contact faculty for manual review.',
          code: 'ATTEMPT_LIMIT_EXCEEDED',
        });
      }

      const studentRow = await db.query.students.findFirst({
        where: eq(students.userId, req.user.id),
      });
      if (!studentRow || studentRow.batchId !== session.batchId) {
        return res.status(403).json({
          error: 'You are not enrolled in the batch for this class session.',
        });
      }

      if (
        settings.mlVerificationEnabled &&
        !studentRow.faceEnrolled &&
        !studentRow.alternativeVerificationMode
      ) {
        return res.status(400).json({
          error: 'Complete facial enrollment in the mobile app before marking attendance.',
          code: 'FACE_NOT_ENROLLED',
        });
      }

      // Mandatory GPS geofence & mock-location enforcement (blocks off-campus video-call proxies)
      const classroomRow = session.classroomId
        ? await db.query.classrooms.findFirst({ where: eq(classrooms.id, session.classroomId) })
        : null;
      const geo = evaluateGeofence({
        location: body.location,
        classroom: classroomRow,
        settings,
      });
      if (!geo.ok) {
        if (geo.code === 'MOCK_LOCATION_DETECTED' || geo.code === 'OUTSIDE_CAMPUS_GEOFENCE') {
          await recordFailedVerificationAttempt(session.id, req.user.id);
          await logAudit({
            actorId: req.user.id,
            actorRole: 'student',
            action: `ATTENDANCE_${geo.code}`,
            entityType: 'attendance_session',
            entityId: session.id,
            metadata: { distanceMeters: geo.distanceMeters ?? null, code: geo.code },
            req,
          });
        }
        return res.status(geo.httpStatus).json({
          error: geo.error,
          code: geo.code,
          distanceMeters: geo.distanceMeters ?? null,
        });
      }

      // Near-Ultrasonic 18.2–19.6 kHz acoustic proximity verification (cannot cross video call codecs)
      const audioCheck = verifyUltrasonicCode(session.id, body.ultrasonicToken);
      if (settings.ultrasonicRequired && !audioCheck.valid) {
        await recordFailedVerificationAttempt(session.id, req.user.id);
        await logAudit({
          actorId: req.user.id,
          actorRole: 'student',
          action: 'ATTENDANCE_ULTRASONIC_FAILED',
          entityType: 'attendance_session',
          entityId: session.id,
          metadata: { reason: audioCheck.reason },
          req,
        });
        return res.status(401).json({
          error:
            'Classroom near-ultrasonic audio verification failed. Ensure your phone mic is unblocked and you are inside the classroom.',
          code: 'ULTRASONIC_FAILED',
        });
      }

      const device = await db.query.devices.findFirst({
        where: and(
          eq(devices.id, body.deviceId),
          eq(devices.studentId, req.user.id),
          eq(devices.status, 'active')
        ),
      });
      if (!device) {
        return res.status(403).json({
          error: 'This device is not your registered active device.',
          code: 'DEVICE_NOT_AUTHORIZED',
        });
      }
      if (body.deviceFingerprint && device.deviceFingerprint !== body.deviceFingerprint) {
        return res.status(403).json({
          error: 'Device hardware mismatch detected. Request an admin device reset.',
          code: 'DEVICE_FINGERPRINT_MISMATCH',
        });
      }

      const existingRecord = await db.query.attendanceRecords.findFirst({
        where: and(
          eq(attendanceRecords.sessionId, session.id),
          eq(attendanceRecords.studentId, req.user.id)
        ),
      });
      if (existingRecord) {
        return res.status(409).json({
          error: `Attendance already recorded for this session (status: ${existingRecord.status}).`,
        });
      }

      const challenge = await issueAttendanceChallenge({
        sessionId: session.id,
        studentId: req.user.id,
        deviceId: device.id,
        rotationSeconds: session.keyRotationSeconds,
        gpsVerified: Boolean(geo.verified),
        gpsDistanceMeters: geo.distanceMeters ?? null,
        ultrasonicVerified: Boolean(audioCheck.valid),
        ultrasonicConfidence: audioCheck.valid ? Number(body.ultrasonicConfidence ?? 1) : null,
      });

      res.json({
        session: {
          id: session.id,
          sessionPublicCode: session.sessionPublicCode,
          subjectCode: session.subjectCode,
          subjectName: session.subjectName,
          batchCode: session.batchCode,
          classroomCode: session.classroomCode,
          classroomName: session.classroomName,
          expiresAt: session.expiresAt,
        },
        challenge,
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
