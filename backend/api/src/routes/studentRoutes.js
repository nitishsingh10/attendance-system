/**
 * @fileoverview Student Routes (@pwioi.com).
 * - Web & Mobile Read APIs: Course Breakdown attendance dashboard, subject session details, schedule
 * - Mobile-Only Write APIs: Device key registration, facial enrollment, and cryptographic + biometric attendance submission
 */
import express from 'express';
import { eq, and, or, desc, asc, inArray, gte, lte, notInArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import {
  students,
  batches,
  batchSubjects,
  subjects,
  users,
  devices,
  deviceResetRequests,
  biometricTemplates,
  attendanceSessions,
  attendanceRecords,
  attendanceEvidence,
  calendarEvents,
  studentCalendarEvents,
  scheduledClasses,
  announcements,
  classrooms,
} from '../db/schema.js';
import { fetchGoogleCalendarEvents } from '../services/googleAuthService.js';
import { authenticate, requireRole, requireRegistrationCompleted } from '../middleware/auth.js';
import {
  normalizePublicKeyToPem,
  verifyDeviceSignature,
  encryptAESGCM,
  decryptAESGCM,
  computeSpkiDerSha256Hex,
  computeFramesHash,
} from '../services/cryptoService.js';
import { validateUploadedImageBase64 } from '../services/imageValidationService.js';
import { verifyNativeAppAttestation } from '../services/attestationService.js';
import {
  issueAttendanceChallenge,
  consumeAndVerifyChallenge,
  claimFreshFrameHash,
  isSessionAttemptLocked,
  recordFailedVerificationAttempt,
} from '../services/redisService.js';
import { enrollFaceEmbedding, runVerificationPipeline } from '../services/mlClientService.js';
import { evaluateVerificationPolicy } from '../services/riskPolicyService.js';
import { getSystemSettings } from '../services/systemSettingsService.js';
import { evaluateGeofence } from '../services/geofenceService.js';
import { logAudit } from '../services/auditService.js';
import { env } from '../config/env.js';

const router = express.Router();

router.use(authenticate, requireRole('student'), requireRegistrationCompleted);

/**
 * GET /api/v1/student/dashboard
 * Returns real Course Breakdown attendance metrics for the student's batch.
 * Used by both Student Web Dashboard (read-only) and Mobile App.
 */
router.get('/dashboard', async (req, res, next) => {
  try {
    const studentRow = await db.query.students.findFirst({
      where: eq(students.userId, req.user.id),
    });
    if (!studentRow) return res.status(404).json({ error: 'Student profile not found' });

    const batch = await db.query.batches.findFirst({
      where: eq(batches.id, studentRow.batchId),
    });

    const allocations = await db
      .select({
        batchSubjectId: batchSubjects.id,
        subjectId: subjects.id,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        credits: subjects.credits,
        minAttendancePercent: subjects.minAttendancePercent,
        teacherName: users.fullName,
      })
      .from(batchSubjects)
      .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
      .leftJoin(users, eq(batchSubjects.teacherId, users.id))
      .where(and(eq(batchSubjects.batchId, studentRow.batchId), eq(batchSubjects.isActive, true)))
      .orderBy(asc(subjects.code));

    if (allocations.length === 0) {
      return res.json({
        student: {
          fullName: req.user.fullName,
          email: req.user.email,
          rollNumber: studentRow.rollNumber,
          batch,
          faceEnrolled: studentRow.faceEnrolled,
          alternativeVerificationMode: studentRow.alternativeVerificationMode,
        },
        overall: { attended: 0, totalSessions: 0, missed: 0, percentage: 0 },
        courses: [],
      });
    }

    const allocationIds = allocations.map((a) => a.batchSubjectId);

    // Auto-close any elapsed active sessions for this student's subjects
    await db
      .update(attendanceSessions)
      .set({ status: 'ended', endedAt: attendanceSessions.expiresAt })
      .where(
        and(
          inArray(attendanceSessions.batchSubjectId, allocationIds),
          eq(attendanceSessions.status, 'active'),
          lte(attendanceSessions.expiresAt, new Date())
        )
      );

    const sessionsList = await db
      .select({
        id: attendanceSessions.id,
        batchSubjectId: attendanceSessions.batchSubjectId,
        status: attendanceSessions.status,
      })
      .from(attendanceSessions)
      .where(inArray(attendanceSessions.batchSubjectId, allocationIds));

    const sessionIds = sessionsList.map((s) => s.id);
    const myRecords =
      sessionIds.length > 0
        ? await db
            .select({
              sessionId: attendanceRecords.sessionId,
              status: attendanceRecords.status,
            })
            .from(attendanceRecords)
            .where(
              and(
                eq(attendanceRecords.studentId, req.user.id),
                inArray(attendanceRecords.sessionId, sessionIds)
              )
            )
        : [];

    const recordBySession = new Map(myRecords.map((r) => [r.sessionId, r.status]));

    let overallAttended = 0;
    let overallPendingOrFlagged = 0;
    let overallTotal = 0;

    const courses = allocations.map((alloc) => {
      const subjectSessions = sessionsList.filter((s) => s.batchSubjectId === alloc.batchSubjectId);
      let attended = 0;
      let pendingOrFlagged = 0;
      let countedSessions = 0;

      for (const sess of subjectSessions) {
        const recStatus = recordBySession.get(sess.id);
        // Count ended sessions OR active sessions where the student already submitted
        if (sess.status === 'ended' || recStatus !== undefined) {
          countedSessions += 1;
          if (recStatus === 'approved') {
            attended += 1;
          } else if (recStatus === 'pending' || recStatus === 'flagged') {
            pendingOrFlagged += 1;
          }
        }
      }

      const missed = Math.max(0, countedSessions - attended - pendingOrFlagged);
      const percentage =
        countedSessions > 0 ? Number(((attended / countedSessions) * 100).toFixed(1)) : 0;

      let standing = 'No Classes';
      if (countedSessions > 0) {
        if (percentage >= alloc.minAttendancePercent) {
          standing = 'Good';
        } else if (percentage >= alloc.minAttendancePercent - 10) {
          standing = 'Warning';
        } else {
          standing = 'Poor';
        }
      }

      overallAttended += attended;
      overallPendingOrFlagged += pendingOrFlagged;
      overallTotal += countedSessions;

      return {
        batchSubjectId: alloc.batchSubjectId,
        subjectCode: alloc.subjectCode,
        subjectName: alloc.subjectName,
        teacherName: alloc.teacherName || 'Unassigned',
        credits: alloc.credits,
        minAttendancePercent: alloc.minAttendancePercent,
        attended,
        missed,
        pendingOrFlagged,
        totalSessions: countedSessions,
        percentage,
        standing,
      };
    });

    const overallMissed = Math.max(0, overallTotal - overallAttended - overallPendingOrFlagged);
    const overallPercentage =
      overallTotal > 0 ? Number(((overallAttended / overallTotal) * 100).toFixed(1)) : 0;

    res.json({
      student: {
        fullName: req.user.fullName,
        email: req.user.email,
        rollNumber: studentRow.rollNumber,
        batch,
        faceEnrolled: studentRow.faceEnrolled,
        alternativeVerificationMode: studentRow.alternativeVerificationMode,
      },
      overall: {
        attended: overallAttended,
        missed: overallMissed,
        pendingOrFlagged: overallPendingOrFlagged,
        totalSessions: overallTotal,
        percentage: overallPercentage,
      },
      courses,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/student/subjects/:batchSubjectId/history
 * Detailed session-by-session breakdown for the Course Breakdown "Click to view details ->" action.
 */
router.get('/subjects/:batchSubjectId/history', async (req, res, next) => {
  try {
    const batchSubjectId = z.string().uuid().parse(req.params.batchSubjectId);
    const studentRow = await db.query.students.findFirst({
      where: eq(students.userId, req.user.id),
    });

    const allocation = await db
      .select({
        id: batchSubjects.id,
        batchId: batchSubjects.batchId,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        minAttendancePercent: subjects.minAttendancePercent,
        teacherName: users.fullName,
      })
      .from(batchSubjects)
      .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
      .leftJoin(users, eq(batchSubjects.teacherId, users.id))
      .where(eq(batchSubjects.id, batchSubjectId))
      .limit(1);

    if (!allocation[0] || allocation[0].batchId !== studentRow?.batchId) {
      return res.status(404).json({ error: 'Subject not found for your batch' });
    }

    // Auto-close any elapsed active sessions for this subject so history matches dashboard
    await db
      .update(attendanceSessions)
      .set({ status: 'ended', endedAt: attendanceSessions.expiresAt })
      .where(
        and(
          eq(attendanceSessions.batchSubjectId, batchSubjectId),
          eq(attendanceSessions.status, 'active'),
          lte(attendanceSessions.expiresAt, new Date())
        )
      );

    const sessions = await db
      .select({
        id: attendanceSessions.id,
        startedAt: attendanceSessions.startedAt,
        expiresAt: attendanceSessions.expiresAt,
        status: attendanceSessions.status,
        classroomCode: classrooms.code,
        classroomName: classrooms.name,
      })
      .from(attendanceSessions)
      .leftJoin(classrooms, eq(attendanceSessions.classroomId, classrooms.id))
      .where(eq(attendanceSessions.batchSubjectId, batchSubjectId))
      .orderBy(desc(attendanceSessions.startedAt));

    const historySessionIds = sessions.map((s) => s.id);
    const records =
      historySessionIds.length > 0
        ? await db
            .select({
              sessionId: attendanceRecords.sessionId,
              status: attendanceRecords.status,
              submissionMethod: attendanceRecords.submissionMethod,
              faceConfidence: attendanceRecords.faceConfidence,
              environmentConfidence: attendanceRecords.environmentConfidence,
              livenessPassed: attendanceRecords.livenessPassed,
              submittedAt: attendanceRecords.submittedAt,
              reviewNotes: attendanceRecords.reviewNotes,
            })
            .from(attendanceRecords)
            .where(
              and(
                eq(attendanceRecords.studentId, req.user.id),
                inArray(attendanceRecords.sessionId, historySessionIds)
              )
            )
        : [];

    const recordMap = new Map(records.map((r) => [r.sessionId, r]));

    const history = sessions.map((s) => {
      const rec = recordMap.get(s.id);
      return {
        sessionId: s.id,
        startedAt: s.startedAt,
        sessionStatus: s.status,
        classroom: s.classroomCode ? `${s.classroomCode} (${s.classroomName})` : 'Unspecified',
        attendanceStatus: rec ? rec.status : s.status === 'ended' ? 'absent' : 'open',
        submissionMethod: rec?.submissionMethod || null,
        submittedAt: rec?.submittedAt || null,
        reviewNotes: rec?.reviewNotes || null,
      };
    });

    res.json({ subject: allocation[0], history });
  } catch (err) {
    next(err);
  }
});

/**
 * Syncs ALL upcoming & today's events from the student's Google Calendar (classes,
 * labs, exams, deadlines, meetings, personal schedules) into `student_calendar_events`.
 */
async function syncStudentCalendarEvents(studentUserId) {
  const windowStart = new Date(Date.now() - 24 * 3600 * 1000);
  const windowEnd = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  const liveEvents = await fetchGoogleCalendarEvents(studentUserId, {
    timeMin: windowStart.toISOString(),
    timeMax: windowEnd.toISOString(),
  });
  const now = new Date();

  await db.transaction(async (tx) => {
    const seenIds = [];
    for (const ev of liveEvents) {
      seenIds.push(ev.googleEventId);
      await tx
        .insert(studentCalendarEvents)
        .values({
          studentId: studentUserId,
          googleEventId: ev.googleEventId,
          summary: ev.summary,
          description: ev.description,
          location: ev.location,
          startTime: ev.startTime,
          endTime: ev.endTime,
          isAllDay: Boolean(ev.isAllDay),
          htmlLink: ev.htmlLink || null,
          syncedAt: now,
        })
        .onConflictDoUpdate({
          target: [studentCalendarEvents.studentId, studentCalendarEvents.googleEventId],
          set: {
            summary: ev.summary,
            description: ev.description,
            location: ev.location,
            startTime: ev.startTime,
            endTime: ev.endTime,
            isAllDay: Boolean(ev.isAllDay),
            htmlLink: ev.htmlLink || null,
            syncedAt: now,
          },
        });
    }

    // Remove deleted/cancelled events within the synced window so timetable stays accurate
    if (seenIds.length > 0) {
      await tx
        .delete(studentCalendarEvents)
        .where(
          and(
            eq(studentCalendarEvents.studentId, studentUserId),
            gte(studentCalendarEvents.startTime, windowStart),
            lte(studentCalendarEvents.startTime, windowEnd),
            notInArray(studentCalendarEvents.googleEventId, seenIds)
          )
        );
    } else {
      await tx
        .delete(studentCalendarEvents)
        .where(
          and(
            eq(studentCalendarEvents.studentId, studentUserId),
            gte(studentCalendarEvents.startTime, windowStart),
            lte(studentCalendarEvents.startTime, windowEnd)
          )
        );
    }

    await tx
      .update(students)
      .set({ calendarConnected: true, lastCalendarSyncAt: now, updatedAt: now })
      .where(eq(students.userId, studentUserId));
  });

  return liveEvents.length;
}

/**
 * Merges faculty-linked batch classes and the student's full personal Google Calendar
 * schedule into one chronologically ordered timetable without dropping personal events.
 */
async function buildUnifiedStudentSchedule(studentUserId, batchId) {
  const since = new Date(Date.now() - 24 * 3600 * 1000);

  const allocations = batchId
    ? await db
        .select({ id: batchSubjects.id })
        .from(batchSubjects)
        .where(eq(batchSubjects.batchId, batchId))
    : [];

  const facultyEvents =
    allocations.length > 0
      ? await db
          .select({
            id: calendarEvents.id,
            summary: calendarEvents.summary,
            description: calendarEvents.description,
            location: calendarEvents.location,
            startTime: calendarEvents.startTime,
            endTime: calendarEvents.endTime,
            subjectCode: subjects.code,
            subjectName: subjects.name,
            teacherName: users.fullName,
            classroomCode: classrooms.code,
          })
          .from(calendarEvents)
          .innerJoin(batchSubjects, eq(calendarEvents.batchSubjectId, batchSubjects.id))
          .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
          .leftJoin(users, eq(calendarEvents.teacherId, users.id))
          .leftJoin(classrooms, eq(calendarEvents.classroomId, classrooms.id))
          .where(
            and(
              inArray(
                calendarEvents.batchSubjectId,
                allocations.map((a) => a.id)
              ),
              gte(calendarEvents.startTime, since)
            )
          )
          .orderBy(asc(calendarEvents.startTime))
      : [];

  const personalEvents = await db
    .select({
      id: studentCalendarEvents.id,
      summary: studentCalendarEvents.summary,
      description: studentCalendarEvents.description,
      location: studentCalendarEvents.location,
      startTime: studentCalendarEvents.startTime,
      endTime: studentCalendarEvents.endTime,
      isAllDay: studentCalendarEvents.isAllDay,
      htmlLink: studentCalendarEvents.htmlLink,
    })
    .from(studentCalendarEvents)
    .where(
      and(
        eq(studentCalendarEvents.studentId, studentUserId),
        gte(studentCalendarEvents.startTime, since)
      )
    )
    .orderBy(asc(studentCalendarEvents.startTime));

  const seenFacultyKeys = new Set(
    facultyEvents.map(
      (ev) => `${ev.summary.trim().toLowerCase()}::${new Date(ev.startTime).getTime()}`
    )
  );

  const adminScheduledEvents =
    allocations.length > 0
      ? await db
          .select({
            id: scheduledClasses.id,
            title: scheduledClasses.title,
            notes: scheduledClasses.notes,
            startTime: scheduledClasses.startTime,
            endTime: scheduledClasses.endTime,
            status: scheduledClasses.status,
            subjectCode: subjects.code,
            subjectName: subjects.name,
            teacherName: users.fullName,
            classroomCode: classrooms.code,
            classroomName: classrooms.name,
          })
          .from(scheduledClasses)
          .innerJoin(batchSubjects, eq(scheduledClasses.batchSubjectId, batchSubjects.id))
          .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
          .leftJoin(users, eq(batchSubjects.teacherId, users.id))
          .leftJoin(classrooms, eq(scheduledClasses.classroomId, classrooms.id))
          .where(
            and(
              inArray(
                scheduledClasses.batchSubjectId,
                allocations.map((a) => a.id)
              ),
              gte(scheduledClasses.endTime, since)
            )
          )
          .orderBy(asc(scheduledClasses.startTime))
      : [];

  const merged = [
    ...adminScheduledEvents.map((sc) => ({
      id: sc.id,
      summary: sc.title || `${sc.subjectCode} — ${sc.subjectName}`,
      description: sc.notes,
      location: sc.classroomName
        ? `${sc.classroomCode} (${sc.classroomName})`
        : sc.classroomCode || null,
      startTime: sc.startTime,
      endTime: sc.endTime,
      isAllDay: false,
      htmlLink: null,
      source: 'admin_schedule',
      scheduleStatus: sc.status,
      subjectCode: sc.subjectCode,
      subjectName: sc.subjectName,
      teacherName: sc.teacherName,
      classroomCode: sc.classroomCode,
    })),
    ...facultyEvents.map((ev) => ({
      ...ev,
      isAllDay: false,
      htmlLink: null,
      source: 'faculty_class',
      scheduleStatus: 'scheduled',
    })),
    ...personalEvents
      .filter(
        (ev) =>
          !seenFacultyKeys.has(
            `${ev.summary.trim().toLowerCase()}::${new Date(ev.startTime).getTime()}`
          )
      )
      .map((ev) => ({
        ...ev,
        subjectCode: 'CALENDAR',
        subjectName: null,
        teacherName: null,
        classroomCode: null,
        source: 'student_calendar',
        scheduleStatus: 'scheduled',
      })),
  ].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

  return merged;
}

/**
 * GET /api/v1/student/announcements
 * Returns active campus and batch-specific announcements for the student.
 */
router.get('/announcements', async (req, res, next) => {
  try {
    const studentRow = await db.query.students.findFirst({
      where: eq(students.userId, req.user.id),
    });
    if (!studentRow) {
      return res.json({ announcements: [] });
    }

    const now = new Date();
    const rows = await db
      .select({
        id: announcements.id,
        title: announcements.title,
        message: announcements.message,
        priority: announcements.priority,
        targetAudience: announcements.targetAudience,
        targetBatchId: announcements.targetBatchId,
        targetBatchCode: batches.code,
        isPinned: announcements.isPinned,
        expiresAt: announcements.expiresAt,
        createdAt: announcements.createdAt,
      })
      .from(announcements)
      .leftJoin(batches, eq(announcements.targetBatchId, batches.id))
      .where(
        and(
          eq(announcements.isActive, true),
          inArray(announcements.targetAudience, ['all', 'students']),
          or(
            isNull(announcements.targetBatchId),
            eq(announcements.targetBatchId, studentRow.batchId)
          ),
          or(isNull(announcements.expiresAt), gte(announcements.expiresAt, now))
        )
      )
      .orderBy(desc(announcements.isPinned), desc(announcements.createdAt));

    res.json({ announcements: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/student/schedule
 * Unified timetable combining faculty batch classes and ALL events from the student's Google Calendar.
 */
router.get('/schedule', async (req, res, next) => {
  try {
    let studentRow = await db.query.students.findFirst({
      where: eq(students.userId, req.user.id),
    });
    if (!studentRow) {
      return res.json({ calendarConnected: false, lastSyncedAt: null, events: [] });
    }

    // Auto-sync personal Google Calendar silently if connected and >10 min stale
    if (
      studentRow.calendarConnected &&
      (!studentRow.lastCalendarSyncAt ||
        Date.now() - new Date(studentRow.lastCalendarSyncAt).getTime() > 10 * 60 * 1000)
    ) {
      try {
        await syncStudentCalendarEvents(req.user.id);
        studentRow = await db.query.students.findFirst({
          where: eq(students.userId, req.user.id),
        });
      } catch {
        // Return cached + faculty timetable gracefully if Google token needs re-auth
      }
    }

    const events = await buildUnifiedStudentSchedule(req.user.id, studentRow.batchId);
    res.json({
      calendarConnected: Boolean(studentRow.calendarConnected),
      lastSyncedAt: studentRow.lastCalendarSyncAt,
      events,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/student/calendar/sync
 * Explicitly refreshes all events from the student's connected Google Calendar.
 */
router.post('/calendar/sync', async (req, res, next) => {
  try {
    const studentRow = await db.query.students.findFirst({
      where: eq(students.userId, req.user.id),
    });
    if (!studentRow) return res.status(404).json({ error: 'Student profile not found' });

    const syncedCount = await syncStudentCalendarEvents(req.user.id);
    const updatedStudent = await db.query.students.findFirst({
      where: eq(students.userId, req.user.id),
    });
    const events = await buildUnifiedStudentSchedule(req.user.id, studentRow.batchId);

    await logAudit({
      actorId: req.user.id,
      actorRole: 'student',
      action: 'STUDENT_CALENDAR_SYNCED',
      entityType: 'student_calendar',
      entityId: req.user.id,
      metadata: { syncedCount },
      req,
    });

    res.json({
      calendarConnected: true,
      syncedCount,
      lastSyncedAt: updatedStudent?.lastCalendarSyncAt || new Date(),
      events,
    });
  } catch (err) {
    next(err);
  }
});

// --- Device Registration & Replacement ---

router.get('/device', async (req, res, next) => {
  try {
    const myDevices = await db
      .select({
        id: devices.id,
        deviceName: devices.deviceName,
        platform: devices.platform,
        osVersion: devices.osVersion,
        keyAlgorithm: devices.keyAlgorithm,
        attestationStatus: devices.attestationStatus,
        status: devices.status,
        registeredAt: devices.registeredAt,
        revokedAt: devices.revokedAt,
      })
      .from(devices)
      .where(eq(devices.studentId, req.user.id))
      .orderBy(desc(devices.registeredAt));

    const resetRequests = await db
      .select()
      .from(deviceResetRequests)
      .where(eq(deviceResetRequests.studentId, req.user.id))
      .orderBy(desc(deviceResetRequests.createdAt));

    res.json({
      activeDevice: myDevices.find((d) => d.status === 'active') || null,
      devices: myDevices,
      resetRequests,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/device/register', async (req, res, next) => {
  try {
    if (req.headers['x-client-platform'] !== 'mobile-app' || req.authClientType !== 'mobile') {
      return res.status(403).json({
        error: 'Devices can only be cryptographically bound from a mobile-authenticated Student App.',
      });
    }

    const body = z
      .object({
        deviceFingerprint: z.string().min(4).max(200),
        deviceName: z.string().min(2).max(120),
        platform: z.enum(['ios', 'android']),
        osVersion: z.string().max(40).optional().nullable(),
        publicKey: z.string().min(32),
        keyAlgorithm: z.enum(['ed25519', 'ecdsa-p256']).default('ed25519'),
        attestationToken: z.string().optional().nullable(),
        deviceIntegrity: z
          .object({
            isPhysicalDevice: z.boolean(),
            isRooted: z.boolean(),
            applicationId: z.string().optional().nullable(),
            buildVersion: z.string().optional().nullable(),
          })
          .optional(),
      })
      .parse(req.body);

    if (body.deviceIntegrity?.isRooted) {
      return res.status(403).json({
        error: 'Rooted or jailbroken devices cannot be registered.',
        code: 'DEVICE_COMPROMISED',
      });
    }
    if (body.deviceIntegrity && body.deviceIntegrity.isPhysicalDevice === false) {
      return res.status(403).json({
        error: 'Emulators and simulators cannot be registered.',
        code: 'EMULATOR_BLOCKED',
      });
    }

    const publicKeyPem = normalizePublicKeyToPem(body.publicKey, body.keyAlgorithm);
    const attestation = await verifyNativeAppAttestation({
      platform: body.platform,
      attestationToken: body.attestationToken,
    });
    if (!attestation.ok) {
      return res.status(403).json({
        error: attestation.error || 'App attestation verification failed.',
        code: 'ATTESTATION_FAILED',
      });
    }
    const attestationStatus = attestation.status;

    const created = await db.transaction(async (tx) => {
      const existingInTx = await tx.query.devices.findFirst({
        where: and(eq(devices.studentId, req.user.id), eq(devices.status, 'active')),
      });
      if (existingInTx) {
        const conflict = new Error(
          'You already have an active registered device. Request an admin-approved device replacement first.'
        );
        conflict.statusCode = 409;
        throw conflict;
      }

      const duplicateHardware = await tx.query.devices.findFirst({
        where: and(
          eq(devices.status, 'active'),
          or(
            eq(devices.publicKeyPem, publicKeyPem),
            eq(devices.deviceFingerprint, body.deviceFingerprint)
          )
        ),
      });
      if (duplicateHardware) {
        const conflict = new Error(
          'This device or hardware key is already bound to another active student account.'
        );
        conflict.statusCode = 409;
        throw conflict;
      }

      const [row] = await tx
        .insert(devices)
        .values({
          studentId: req.user.id,
          deviceFingerprint: body.deviceFingerprint,
          deviceName: body.deviceName,
          platform: body.platform,
          osVersion: body.osVersion || null,
          publicKeyPem,
          keyAlgorithm: body.keyAlgorithm,
          attestationStatus,
          status: 'active',
        })
        .returning();
      return row;
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'student',
      action: 'STUDENT_REGISTERED_DEVICE',
      entityType: 'device',
      entityId: created.id,
      metadata: {
        platform: body.platform,
        keyAlgorithm: body.keyAlgorithm,
        attestationStatus,
      },
      req,
    });

    res.status(201).json({
      device: {
        id: created.id,
        deviceName: created.deviceName,
        platform: created.platform,
        keyAlgorithm: created.keyAlgorithm,
        publicKeyFingerprint: computeSpkiDerSha256Hex(publicKeyPem),
        attestationStatus: created.attestationStatus,
        status: created.status,
        registeredAt: created.registeredAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/device/reset-request', async (req, res, next) => {
  try {
    const body = z
      .object({
        reason: z.string().min(5).max(500),
      })
      .parse(req.body);

    const activeDevice = await db.query.devices.findFirst({
      where: and(eq(devices.studentId, req.user.id), eq(devices.status, 'active')),
    });

    const pending = await db.query.deviceResetRequests.findFirst({
      where: and(
        eq(deviceResetRequests.studentId, req.user.id),
        eq(deviceResetRequests.status, 'pending')
      ),
    });
    if (pending) {
      return res.status(409).json({ error: 'You already have a pending device replacement request.' });
    }

    const [created] = await db
      .insert(deviceResetRequests)
      .values({
        studentId: req.user.id,
        oldDeviceId: activeDevice?.id || null,
        reason: body.reason,
        status: 'pending',
      })
      .returning();

    res.status(201).json({ request: created });
  } catch (err) {
    next(err);
  }
});

// --- Facial Biometric Enrollment & Withdrawal ---

const largeUploadParser = express.json({ limit: '12mb' });

router.post('/biometrics/enroll', largeUploadParser, async (req, res, next) => {
  try {
    if (req.headers['x-client-platform'] !== 'mobile-app' || req.authClientType !== 'mobile') {
      return res.status(403).json({
        error: 'Facial enrollment must be performed in a mobile-authenticated Student App.',
      });
    }

    const body = z
      .object({
        imagesBase64: z.array(z.string().min(100)).min(1).max(5),
      })
      .parse(req.body);

    const studentRow = await db.query.students.findFirst({
      where: eq(students.userId, req.user.id),
    });
    if (!studentRow?.biometricConsentGiven) {
      return res.status(403).json({
        error: 'Biometric consent is required before enrolling facial embeddings.',
      });
    }

    // H4: Prevent self-service face replacement unless an Admin has reset the template
    const existingTemplate = await db.query.biometricTemplates.findFirst({
      where: eq(biometricTemplates.studentId, req.user.id),
    });
    if (existingTemplate || studentRow.faceEnrolled) {
      return res.status(409).json({
        error:
          'Your facial template is already enrolled and locked. Ask an Administrator to reset your biometric enrollment if you need to re-enroll.',
        code: 'FACE_ALREADY_ENROLLED',
      });
    }

    for (const imgB64 of body.imagesBase64) {
      const check = await validateUploadedImageBase64(imgB64);
      if (!check.ok) {
        return res.status(400).json({ error: 'Invalid photo' });
      }
    }

    // Generate facial embedding in the isolated ML service (raw frames discarded immediately)
    const mlRes = await enrollFaceEmbedding(body.imagesBase64);

    // Encrypt embedding vector at rest using AES-256-GCM
    const encrypted = encryptAESGCM(
      JSON.stringify(mlRes.embedding),
      env.BIOMETRIC_ENCRYPTION_KEY
    );

    const now = new Date();
    const retentionExpiresAt = new Date(
      now.getTime() + env.BIOMETRIC_RETENTION_DAYS * 24 * 3600 * 1000
    );

    await db.transaction(async (tx) => {
      const recheck = await tx.query.biometricTemplates.findFirst({
        where: eq(biometricTemplates.studentId, req.user.id),
      });
      if (recheck) {
        const conflict = new Error('Facial template is already enrolled.');
        conflict.statusCode = 409;
        throw conflict;
      }

      await tx.insert(biometricTemplates).values({
        studentId: req.user.id,
        encryptedEmbedding: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        encryptedBaselineEmbedding: encrypted.ciphertext,
        baselineIv: encrypted.iv,
        baselineAuthTag: encrypted.authTag,
        samplesCount: 1,
        keyVersion: 'v1',
        modelName: mlRes.model_name,
        embeddingDim: mlRes.embedding_dim,
        qualityScore: mlRes.quality_score,
        retentionExpiresAt,
        updatedAt: now,
      });

      await tx
        .update(students)
        .set({
          faceEnrolled: true,
          faceEnrolledAt: now,
          alternativeVerificationMode: false,
          updatedAt: now,
        })
        .where(eq(students.userId, req.user.id));
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'student',
      action: 'STUDENT_FACE_ENROLLED',
      entityType: 'biometric_template',
      entityId: req.user.id,
      metadata: { modelName: mlRes.model_name, qualityScore: mlRes.quality_score },
      req,
    });

    res.json({
      faceEnrolled: true,
      modelName: mlRes.model_name,
      qualityScore: mlRes.quality_score,
      retentionExpiresAt,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/biometrics/withdraw', async (req, res, next) => {
  try {
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx.delete(biometricTemplates).where(eq(biometricTemplates.studentId, req.user.id));
      await tx
        .update(students)
        .set({
          biometricConsentGiven: false,
          faceEnrolled: false,
          faceEnrolledAt: null,
          alternativeVerificationMode: true,
          updatedAt: now,
        })
        .where(eq(students.userId, req.user.id));
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'student',
      action: 'STUDENT_WITHDREW_BIOMETRIC_CONSENT',
      entityType: 'student',
      entityId: req.user.id,
      req,
    });

    res.json({
      message: 'Biometric template deleted. Alternative faculty verification mode enabled.',
    });
  } catch (err) {
    next(err);
  }
});

// --- Mobile-Only Attendance Submission ---

async function saveAttendanceRecordWithEvidence({
  recordValues,
  primaryFrameBase64,
  primaryMimeType = 'image/jpeg',
  evidenceExpiresAt,
}) {
  return db.transaction(async (tx) => {
    const [inserted] = await tx.insert(attendanceRecords).values(recordValues).returning();
    if (primaryFrameBase64 && evidenceExpiresAt) {
      const rawImage = primaryFrameBase64.includes(',')
        ? primaryFrameBase64.split(',', 2)[1]
        : primaryFrameBase64;
      const encryptedImg = encryptAESGCM(rawImage, env.EVIDENCE_ENCRYPTION_KEY);

      await tx.insert(attendanceEvidence).values({
        recordId: inserted.id,
        encryptedImage: encryptedImg.ciphertext,
        iv: encryptedImg.iv,
        authTag: encryptedImg.authTag,
        mimeType: primaryMimeType,
        expiresAt: evidenceExpiresAt,
      });

      const [updated] = await tx
        .update(attendanceRecords)
        .set({ evidenceReferenceId: inserted.id })
        .where(eq(attendanceRecords.id, inserted.id))
        .returning();
      return updated || inserted;
    }
    return inserted;
  });
}

function formatRecordResponse(record) {
  return {
    record: {
      id: record.id,
      status: record.status,
      riskLevel: record.riskLevel,
      riskFlags: record.riskFlags,
      signals: {
        qrValid: record.qrValid,
        deviceSignatureValid: record.deviceSignatureValid,
        gpsVerified: record.gpsVerified,
        gpsDistanceMeters: record.gpsDistanceMeters,
        ultrasonicVerified: record.ultrasonicVerified,
        ultrasonicConfidence: record.ultrasonicConfidence,
        faceMatched: record.faceMatched,
        faceConfidence: record.faceConfidence,
        environmentMatched: record.environmentMatched,
        environmentConfidence: record.environmentConfidence,
        livenessPassed: record.livenessPassed,
        livenessScore: record.livenessScore,
      },
      submittedAt: record.submittedAt,
    },
  };
}

router.post('/attendance/submit', largeUploadParser, async (req, res, next) => {
  try {
    // Enforce Mobile App only attendance marking (client header + mobile-scoped JWT)
    if (req.headers['x-client-platform'] !== 'mobile-app' || req.authClientType !== 'mobile') {
      return res.status(403).json({
        error: 'Attendance can only be marked from a mobile-authenticated Student App.',
      });
    }

    const body = z
      .object({
        sessionId: z.string().uuid(),
        deviceId: z.string().uuid(),
        deviceFingerprint: z.string().min(4).max(200).optional(),
        challengeId: z.string().uuid(),
        nonce: z.string().min(10),
        serverSignature: z.string().min(32),
        deviceSignature: z.string().min(20),
        signedTimestamp: z.number().int(),
        framesHash: z.string().length(64),
        framesBase64: z.array(z.string().min(100)).min(1).max(6),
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
        manualVerificationRequested: z.boolean().optional().default(false),
        deviceIntegrity: z
          .object({
            isPhysicalDevice: z.boolean(),
            isRooted: z.boolean(),
            applicationId: z.string().optional().nullable(),
          })
          .optional(),
      })
      .parse(req.body);

    if (body.deviceIntegrity?.isRooted) {
      return res.status(403).json({
        error: 'Attendance submission blocked on rooted or jailbroken devices.',
        code: 'DEVICE_COMPROMISED',
      });
    }
    if (body.deviceIntegrity && body.deviceIntegrity.isPhysicalDevice === false) {
      return res.status(403).json({
        error: 'Attendance submission blocked on emulators.',
        code: 'EMULATOR_BLOCKED',
      });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - body.signedTimestamp) > 45) {
      return res.status(401).json({
        error: 'Submission timestamp is stale or skewed. Scan the QR again.',
      });
    }

    // 1. Validate session is active
    const session = await db.query.attendanceSessions.findFirst({
      where: eq(attendanceSessions.id, body.sessionId),
    });
    if (!session || session.status !== 'active' || new Date(session.expiresAt) <= new Date()) {
      return res.status(410).json({ error: 'Attendance session has expired or ended.' });
    }

    if (await isSessionAttemptLocked(session.id, req.user.id)) {
      return res.status(429).json({
        error: 'Maximum verification attempts exceeded for this session. Ask faculty for manual review.',
      });
    }

    // 2. Prevent duplicate submissions before running ML
    const existing = await db.query.attendanceRecords.findFirst({
      where: and(
        eq(attendanceRecords.sessionId, session.id),
        eq(attendanceRecords.studentId, req.user.id)
      ),
    });
    if (existing) {
      return res.status(409).json({
        error: 'Duplicate attendance submission rejected.',
        existingStatus: existing.status,
      });
    }

    // 3. Verify cryptographic integrity of captured camera frames & reject replayed frame bytes
    const computedFramesHash = computeFramesHash(body.framesBase64);
    if (computedFramesHash !== body.framesHash.toLowerCase()) {
      await recordFailedVerificationAttempt(session.id, req.user.id);
      await logAudit({
        actorId: req.user.id,
        actorRole: 'student',
        action: 'ATTENDANCE_FRAME_HASH_MISMATCH',
        entityType: 'attendance_session',
        entityId: session.id,
        req,
      });
      return res.status(401).json({ error: 'Captured frame integrity check failed.' });
    }

    const isFreshFrame = await claimFreshFrameHash(computedFramesHash, req.user.id);
    if (!isFreshFrame) {
      await recordFailedVerificationAttempt(session.id, req.user.id);
      await logAudit({
        actorId: req.user.id,
        actorRole: 'student',
        action: 'ATTENDANCE_REPLAY_FRAME_DETECTED',
        entityType: 'attendance_session',
        entityId: session.id,
        req,
      });
      return res.status(403).json({ error: 'Duplicate or replayed camera frames detected.' });
    }

    // 4. Consume single-use cryptographic challenge from Redis
    const challengeResult = await consumeAndVerifyChallenge({
      challengeId: body.challengeId,
      sessionId: session.id,
      studentId: req.user.id,
      deviceId: body.deviceId,
      nonce: body.nonce,
      serverSignature: body.serverSignature,
    });

    if (!challengeResult.valid) {
      await recordFailedVerificationAttempt(session.id, req.user.id);
      return res.status(401).json({
        error: 'QR challenge verification failed.',
        reason: challengeResult.reason,
      });
    }

    // 5. Verify registered active device, hardware fingerprint, & cryptographic Ed25519 signature
    const device = await db.query.devices.findFirst({
      where: and(
        eq(devices.id, body.deviceId),
        eq(devices.studentId, req.user.id),
        eq(devices.status, 'active')
      ),
    });
    if (!device) {
      return res.status(403).json({ error: 'Device not registered or revoked.' });
    }
    if (body.deviceFingerprint && device.deviceFingerprint !== body.deviceFingerprint) {
      await recordFailedVerificationAttempt(session.id, req.user.id);
      await logAudit({
        actorId: req.user.id,
        actorRole: 'student',
        action: 'ATTENDANCE_DEVICE_FINGERPRINT_MISMATCH',
        entityType: 'attendance_session',
        entityId: session.id,
        metadata: { deviceId: device.id },
        req,
      });
      return res.status(403).json({ error: 'Device hardware mismatch detected.' });
    }

    // 5. Re-verify mandatory GPS geofence & mock-location status on submission
    const settings = await getSystemSettings();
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
          action: `ATTENDANCE_SUBMIT_${geo.code}`,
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

    if (settings.ultrasonicRequired && !challengeResult.challenge.ultrasonicVerified) {
      return res.status(401).json({
        error: 'Classroom near-ultrasonic audio check was not verified on this challenge.',
        code: 'ULTRASONIC_FAILED',
      });
    }

    const latFixed = body.location ? Number(body.location.latitude).toFixed(5) : '0.00000';
    const lngFixed = body.location ? Number(body.location.longitude).toFixed(5) : '0.00000';
    const signedMessage = `${body.challengeId}:${body.nonce}:${session.id}:${body.signedTimestamp}:${computedFramesHash}:${latFixed}:${lngFixed}`;
    const deviceSignatureValid = verifyDeviceSignature({
      publicKeyPem: device.publicKeyPem,
      keyAlgorithm: device.keyAlgorithm,
      message: signedMessage,
      signatureBase64: body.deviceSignature,
    });

    if (!deviceSignatureValid) {
      await recordFailedVerificationAttempt(session.id, req.user.id);
      await logAudit({
        actorId: req.user.id,
        actorRole: 'student',
        action: 'ATTENDANCE_INVALID_DEVICE_SIGNATURE',
        entityType: 'attendance_session',
        entityId: session.id,
        metadata: { deviceId: device.id },
        req,
      });
      return res.status(401).json({ error: 'Cryptographic device signature verification failed.' });
    }

    const resolvedGpsDistance =
      geo.distanceMeters ?? challengeResult.challenge.gpsDistanceMeters ?? null;
    const resolvedGpsVerified = Boolean(geo.verified);
    const resolvedUltrasonicVerified = Boolean(challengeResult.challenge.ultrasonicVerified);
    const resolvedUltrasonicConfidence =
      challengeResult.challenge.ultrasonicConfidence ?? null;

    // C2 / H5: Decode & verify every uploaded frame via sharp before storing or sending to ML
    let primaryMimeType = 'image/jpeg';
    for (let i = 0; i < body.framesBase64.length; i += 1) {
      const check = await validateUploadedImageBase64(body.framesBase64[i]);
      if (!check.ok) {
        return res.status(400).json({ error: 'Invalid photo' });
      }
      if (i === 0) {
        const fmt = check.meta?.format;
        primaryMimeType =
          fmt === 'png'
            ? 'image/png'
            : fmt === 'webp'
              ? 'image/webp'
              : fmt === 'heif'
                ? 'image/heif'
                : 'image/jpeg';
      }
    }

    if (!settings.mlVerificationEnabled) {
      // Manual Photo Gallery Mode (ML off):
      // Save submission as 'pending' (never auto-'approved' without verification)
      // and retain encrypted photo for faculty review inside a single DB transaction.
      const evidenceExpiresAt = new Date(
        Date.now() + env.EVIDENCE_RETENTION_HOURS * 3600 * 1000
      );

      const record = await saveAttendanceRecordWithEvidence({
        recordValues: {
          sessionId: session.id,
          studentId: req.user.id,
          deviceId: device.id,
          challengeId: body.challengeId,
          challengeKeyEpoch: challengeResult.challenge.keyEpoch,
          status: 'pending',
          submissionMethod: 'mobile_photo_review',
          qrValid: true,
          deviceSignatureValid: true,
          gpsVerified: resolvedGpsVerified,
          gpsDistanceMeters: resolvedGpsDistance,
          ultrasonicVerified: resolvedUltrasonicVerified,
          ultrasonicConfidence: resolvedUltrasonicConfidence,
          faceMatched: null,
          faceConfidence: null,
          environmentMatched: null,
          environmentConfidence: null,
          livenessPassed: null,
          livenessScore: null,
          livenessChallengeType: challengeResult.challenge.livenessChallenge,
          riskLevel: 'low',
          riskFlags: ['ml_verification_disabled_by_admin'],
          evidenceExpiresAt,
        },
        primaryFrameBase64: body.framesBase64[0],
        primaryMimeType,
        evidenceExpiresAt,
      });

      await logAudit({
        actorId: req.user.id,
        actorRole: 'student',
        action: 'ATTENDANCE_SUBMITTED_MANUAL_PHOTO_REVIEW',
        entityType: 'attendance_record',
        entityId: record.id,
        metadata: {
          sessionId: session.id,
          mlVerificationEnabled: false,
        },
        req,
      });

      return res.status(201).json(formatRecordResponse(record));
    }

    // 6. Fetch & decrypt enrolled biometric embedding (ML Verification Enabled)
    const studentRow = await db.query.students.findFirst({
      where: eq(students.userId, req.user.id),
    });
    const biometric = await db.query.biometricTemplates.findFirst({
      where: eq(biometricTemplates.studentId, req.user.id),
    });

    if (!biometric) {
      // L1: Route students in alternativeVerificationMode to manual faculty review instead of blocking
      if (studentRow?.alternativeVerificationMode) {
        const evidenceExpiresAt = new Date(
          Date.now() + env.EVIDENCE_RETENTION_HOURS * 3600 * 1000
        );
        const record = await saveAttendanceRecordWithEvidence({
          recordValues: {
            sessionId: session.id,
            studentId: req.user.id,
            deviceId: device.id,
            challengeId: body.challengeId,
            challengeKeyEpoch: challengeResult.challenge.keyEpoch,
            status: 'pending',
            submissionMethod: 'mobile_alternative_manual',
            qrValid: true,
            deviceSignatureValid: true,
            gpsVerified: resolvedGpsVerified,
            gpsDistanceMeters: resolvedGpsDistance,
            ultrasonicVerified: resolvedUltrasonicVerified,
            ultrasonicConfidence: resolvedUltrasonicConfidence,
            faceMatched: null,
            faceConfidence: null,
            environmentMatched: null,
            environmentConfidence: null,
            livenessPassed: null,
            livenessScore: null,
            livenessChallengeType: challengeResult.challenge.livenessChallenge,
            riskLevel: 'medium',
            riskFlags: ['alternative_manual_verification_requested'],
            evidenceExpiresAt,
          },
          primaryFrameBase64: body.framesBase64[0],
          primaryMimeType,
          evidenceExpiresAt,
        });

        await logAudit({
          actorId: req.user.id,
          actorRole: 'student',
          action: 'ATTENDANCE_SUBMITTED_ALTERNATIVE_MANUAL',
          entityType: 'attendance_record',
          entityId: record.id,
          metadata: { sessionId: session.id },
          req,
        });

        return res.status(201).json(formatRecordResponse(record));
      }

      return res.status(400).json({
        error: 'No enrolled facial embedding found. Enroll your face in Profile first.',
      });
    }

    if (biometric.modelName !== 'yunet+sface-onnx') {
      return res.status(409).json({
        error:
          'Your facial template was created with an outdated model. Re-enroll your face in Profile -> Enroll Face.',
        code: 'REENROLL_REQUIRED',
      });
    }

    // 7. Check if classroom reference dataset exists
    const hasClassroomReference = Boolean(classroomRow?.mlProfileReady);

    const referenceEmbedding = JSON.parse(
      decryptAESGCM(
        {
          ciphertext: biometric.encryptedEmbedding,
          iv: biometric.iv,
          authTag: biometric.authTag,
        },
        env.BIOMETRIC_ENCRYPTION_KEY
      )
    );

    // 8. Run isolated Python FastAPI ML pipeline (Face + Liveness + Separate Classroom Environment)
    const mlResult = await runVerificationPipeline({
      framesBase64: body.framesBase64,
      referenceEmbedding,
      classroomId: hasClassroomReference ? session.classroomId : null,
      livenessChallenge: challengeResult.challenge.livenessChallenge,
    });

    // 9. Evaluate independent signals via Policy & Risk Layer with live calibrated thresholds
    const policy = evaluateVerificationPolicy({
      qrValid: true,
      deviceSignatureValid: true,
      mlResult,
      hasClassroomReference,
      thresholds: settings,
    });

    if (policy.decision === 'retry_required') {
      await recordFailedVerificationAttempt(session.id, req.user.id);
      const nextChallenge = await issueAttendanceChallenge({
        sessionId: session.id,
        studentId: req.user.id,
        deviceId: device.id,
        rotationSeconds: session.keyRotationSeconds,
        gpsVerified: resolvedGpsVerified,
        gpsDistanceMeters: resolvedGpsDistance,
        ultrasonicVerified: resolvedUltrasonicVerified,
        ultrasonicConfidence: resolvedUltrasonicConfidence,
      });
      return res.status(422).json({
        retryRequired: true,
        message: policy.retryMessage,
        riskFlags: policy.riskFlags,
        nextChallenge,
      });
    }

    // Store encrypted verification snapshot for ALL mobile submissions (present, flagged, rejected)
    // inside a single transaction so faculty can visually review every student.
    const evidenceExpiresAt = new Date(
      Date.now() + env.EVIDENCE_RETENTION_HOURS * 3600 * 1000
    );

    const record = await saveAttendanceRecordWithEvidence({
      recordValues: {
        sessionId: session.id,
        studentId: req.user.id,
        deviceId: device.id,
        challengeId: body.challengeId,
        challengeKeyEpoch: challengeResult.challenge.keyEpoch,
        status: policy.status,
        submissionMethod: 'mobile_biometric',
        qrValid: true,
        deviceSignatureValid: true,
        gpsVerified: resolvedGpsVerified,
        gpsDistanceMeters: resolvedGpsDistance,
        ultrasonicVerified: resolvedUltrasonicVerified,
        ultrasonicConfidence: resolvedUltrasonicConfidence,
        faceMatched: Boolean(mlResult.face?.matched),
        faceConfidence: mlResult.face?.confidence ?? null,
        environmentMatched: hasClassroomReference ? Boolean(mlResult.environment?.matched) : null,
        environmentConfidence: hasClassroomReference
          ? mlResult.environment?.confidence ?? null
          : null,
        livenessPassed: Boolean(mlResult.liveness?.passed),
        livenessScore: mlResult.liveness?.score ?? null,
        livenessChallengeType: challengeResult.challenge.livenessChallenge,
        riskLevel: policy.riskLevel,
        riskFlags: policy.riskFlags,
        evidenceExpiresAt,
      },
      primaryFrameBase64: body.framesBase64[0],
      primaryMimeType,
      evidenceExpiresAt,
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'student',
      action: `ATTENDANCE_SUBMITTED_${policy.status.toUpperCase()}`,
      entityType: 'attendance_record',
      entityId: record.id,
      metadata: {
        sessionId: session.id,
        riskLevel: policy.riskLevel,
        riskFlags: policy.riskFlags,
        faceConfidence: record.faceConfidence,
        environmentConfidence: record.environmentConfidence,
        livenessScore: record.livenessScore,
      },
      req,
    });

    res.status(201).json(formatRecordResponse(record));
  } catch (err) {
    next(err);
  }
});

export default router;
