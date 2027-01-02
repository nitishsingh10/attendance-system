/**
 * @fileoverview Teacher / Faculty Routes (@pw.live).
 * Covers:
 * - Viewing assigned subjects & batches
 * - Syncing live Google Calendar events and linking them to courses/classrooms
 * - Viewing session history & submission counts
 * - Faculty Review Queue (flagged/borderline submissions with independent signals)
 * - Manual / alternative attendance approval per Section 10
 */
import express from 'express';
import { eq, and, or, gte, isNull, desc, asc, inArray, lte } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import {
  batchSubjects,
  batches,
  subjects,
  classrooms,
  calendarEvents,
  scheduledClasses,
  announcements,
  attendanceSessions,
  attendanceRecords,
  attendanceEvidence,
  students,
  users,
  teachers,
} from '../db/schema.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { decryptAESGCM } from '../services/cryptoService.js';
import { createThumbnailBase64 } from '../services/imageValidationService.js';
import { processFacultyFeedback } from '../services/mlFeedbackService.js';
import { env } from '../config/env.js';
import { fetchTeacherGoogleCalendarEvents } from '../services/googleAuthService.js';
import { logAudit } from '../services/auditService.js';

const router = express.Router();

router.use(authenticate, requireRole('teacher'));

/**
 * GET /api/v1/teacher/subjects
 * Lists all batch-subject allocations assigned to this teacher.
 */
router.get('/subjects', async (req, res, next) => {
  try {
    const rows = await db
      .select({
        id: batchSubjects.id,
        batchId: batches.id,
        batchCode: batches.code,
        batchName: batches.name,
        subjectId: subjects.id,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        minAttendancePercent: subjects.minAttendancePercent,
        academicTerm: batchSubjects.academicTerm,
      })
      .from(batchSubjects)
      .innerJoin(batches, eq(batchSubjects.batchId, batches.id))
      .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
      .where(and(eq(batchSubjects.teacherId, req.user.id), eq(batchSubjects.isActive, true)))
      .orderBy(asc(batches.code), asc(subjects.code));

    res.json({ subjects: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/teacher/classrooms
 * Lists available classrooms and whether classroom environment ML references exist.
 */
router.get('/classrooms', async (_req, res, next) => {
  try {
    const rows = await db.select().from(classrooms).orderBy(asc(classrooms.code));
    res.json({ classrooms: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * Syncs Google Calendar events for a teacher and auto-links matching subjects, batches, and classrooms.
 */
async function syncTeacherCalendarEvents(teacherUserId) {
  const liveEvents = await fetchTeacherGoogleCalendarEvents(teacherUserId);
  const now = new Date();

  const teacherAllocations = await db
    .select({
      id: batchSubjects.id,
      subjectCode: subjects.code,
      subjectName: subjects.name,
      batchCode: batches.code,
      batchName: batches.name,
    })
    .from(batchSubjects)
    .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
    .innerJoin(batches, eq(batchSubjects.batchId, batches.id))
    .where(and(eq(batchSubjects.teacherId, teacherUserId), eq(batchSubjects.isActive, true)));

  const allClassrooms = await db.select().from(classrooms);

  for (const ev of liveEvents) {
    const haystack = `${ev.summary || ''} ${ev.description || ''} ${ev.location || ''}`.toLowerCase();

    const matchedAlloc = teacherAllocations.find(
      (a) =>
        haystack.includes(a.subjectCode.toLowerCase()) ||
        (a.subjectName.length >= 4 && haystack.includes(a.subjectName.toLowerCase())) ||
        haystack.includes(a.batchCode.toLowerCase())
    );

    const matchedRoom = allClassrooms.find(
      (c) =>
        haystack.includes(c.code.toLowerCase()) ||
        (c.name.length >= 4 && haystack.includes(c.name.toLowerCase()))
    );

    const existing = await db.query.calendarEvents.findFirst({
      where: and(
        eq(calendarEvents.teacherId, teacherUserId),
        eq(calendarEvents.googleEventId, ev.googleEventId)
      ),
    });

    const autoBatchSubjectId = existing?.batchSubjectId ?? matchedAlloc?.id ?? null;
    const autoClassroomId = existing?.classroomId ?? matchedRoom?.id ?? null;

    await db
      .insert(calendarEvents)
      .values({
        teacherId: teacherUserId,
        googleEventId: ev.googleEventId,
        summary: ev.summary,
        description: ev.description,
        location: ev.location,
        startTime: ev.startTime,
        endTime: ev.endTime,
        batchSubjectId: autoBatchSubjectId,
        classroomId: autoClassroomId,
        syncedAt: now,
      })
      .onConflictDoUpdate({
        target: [calendarEvents.teacherId, calendarEvents.googleEventId],
        set: {
          summary: ev.summary,
          description: ev.description,
          location: ev.location,
          startTime: ev.startTime,
          endTime: ev.endTime,
          batchSubjectId: autoBatchSubjectId,
          classroomId: autoClassroomId,
          syncedAt: now,
        },
      });
  }

  await db
    .update(teachers)
    .set({ lastCalendarSyncAt: now, updatedAt: now })
    .where(eq(teachers.userId, teacherUserId));

  return liveEvents.length;
}

/**
 * GET /api/v1/teacher/calendar/events
 * Returns calendar events synced from the teacher's Google Calendar (auto-syncing if stale).
 */
router.get('/calendar/events', async (req, res, next) => {
  try {
    const teacherProfile = await db.query.teachers.findFirst({
      where: eq(teachers.userId, req.user.id),
    });

    const tenMinsAgo = Date.now() - 10 * 60 * 1000;
    const needsAutoSync =
      Boolean(teacherProfile?.calendarConnected) &&
      (!teacherProfile?.lastCalendarSyncAt ||
        new Date(teacherProfile.lastCalendarSyncAt).getTime() < tenMinsAgo);

    if (needsAutoSync) {
      await syncTeacherCalendarEvents(req.user.id).catch(() => null);
    }

    const events = await db
      .select({
        id: calendarEvents.id,
        googleEventId: calendarEvents.googleEventId,
        summary: calendarEvents.summary,
        description: calendarEvents.description,
        location: calendarEvents.location,
        startTime: calendarEvents.startTime,
        endTime: calendarEvents.endTime,
        batchSubjectId: calendarEvents.batchSubjectId,
        classroomId: calendarEvents.classroomId,
        syncedAt: calendarEvents.syncedAt,
      })
      .from(calendarEvents)
      .where(eq(calendarEvents.teacherId, req.user.id))
      .orderBy(asc(calendarEvents.startTime));

    res.json({
      calendarConnected: Boolean(teacherProfile?.calendarConnected),
      lastCalendarSyncAt: teacherProfile?.lastCalendarSyncAt || null,
      events,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/teacher/calendar/sync
 * Fetches live events from the teacher's Google Calendar API and upserts them into PostgreSQL.
 */
router.post('/calendar/sync', async (req, res, next) => {
  try {
    const syncedCount = await syncTeacherCalendarEvents(req.user.id);

    await logAudit({
      actorId: req.user.id,
      actorRole: 'teacher',
      action: 'TEACHER_SYNCED_GOOGLE_CALENDAR',
      entityType: 'calendar',
      metadata: { syncedCount },
      req,
    });

    const stored = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.teacherId, req.user.id))
      .orderBy(asc(calendarEvents.startTime));

    res.json({ syncedCount, events: stored });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/v1/teacher/calendar/events/:id/link
 * Links a Google Calendar event to an institutional batch-subject and classroom.
 */
router.patch('/calendar/events/:id/link', async (req, res, next) => {
  try {
    const eventId = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        batchSubjectId: z.string().uuid().nullable(),
        classroomId: z.string().uuid().nullable().optional(),
      })
      .parse(req.body);

    const existing = await db.query.calendarEvents.findFirst({
      where: and(eq(calendarEvents.id, eventId), eq(calendarEvents.teacherId, req.user.id)),
    });
    if (!existing) return res.status(404).json({ error: 'Calendar event not found' });

    if (body.batchSubjectId) {
      const allocation = await db.query.batchSubjects.findFirst({
        where: and(
          eq(batchSubjects.id, body.batchSubjectId),
          eq(batchSubjects.teacherId, req.user.id),
          eq(batchSubjects.isActive, true)
        ),
      });
      if (!allocation) {
        return res.status(403).json({
          error: 'You are not assigned to this subject-batch allocation.',
        });
      }
    }

    if (body.classroomId) {
      const room = await db.query.classrooms.findFirst({
        where: eq(classrooms.id, body.classroomId),
      });
      if (!room) {
        return res.status(404).json({ error: 'Classroom not found' });
      }
    }

    const [updated] = await db
      .update(calendarEvents)
      .set({
        batchSubjectId: body.batchSubjectId,
        ...(body.classroomId !== undefined ? { classroomId: body.classroomId } : {}),
      })
      .where(eq(calendarEvents.id, eventId))
      .returning();

    res.json({ event: updated });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/teacher/schedules
 * Returns Admin-scheduled and rescheduled class slots assigned to this teacher.
 */
router.get('/schedules', async (req, res, next) => {
  try {
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const rows = await db
      .select({
        id: scheduledClasses.id,
        batchSubjectId: scheduledClasses.batchSubjectId,
        batchId: batches.id,
        batchCode: batches.code,
        batchName: batches.name,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        classroomId: classrooms.id,
        classroomCode: classrooms.code,
        classroomName: classrooms.name,
        title: scheduledClasses.title,
        notes: scheduledClasses.notes,
        startTime: scheduledClasses.startTime,
        endTime: scheduledClasses.endTime,
        status: scheduledClasses.status,
      })
      .from(scheduledClasses)
      .innerJoin(batchSubjects, eq(scheduledClasses.batchSubjectId, batchSubjects.id))
      .innerJoin(batches, eq(batchSubjects.batchId, batches.id))
      .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
      .leftJoin(classrooms, eq(scheduledClasses.classroomId, classrooms.id))
      .where(
        and(
          eq(batchSubjects.teacherId, req.user.id),
          gte(scheduledClasses.endTime, since)
        )
      )
      .orderBy(asc(scheduledClasses.startTime));

    res.json({ schedules: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/teacher/announcements
 * Active campus & faculty announcements published by Admin.
 */
router.get('/announcements', async (_req, res, next) => {
  try {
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
          inArray(announcements.targetAudience, ['all', 'teachers']),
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
 * GET /api/v1/teacher/sessions
 * Lists recent and active attendance sessions conducted by this teacher.
 */
router.get('/sessions', async (req, res, next) => {
  try {
    // Auto-close any active sessions whose timer has elapsed
    await db
      .update(attendanceSessions)
      .set({ status: 'ended', endedAt: attendanceSessions.expiresAt })
      .where(
        and(
          eq(attendanceSessions.teacherId, req.user.id),
          eq(attendanceSessions.status, 'active'),
          lte(attendanceSessions.expiresAt, new Date())
        )
      );

    const rows = await db
      .select({
        id: attendanceSessions.id,
        sessionPublicCode: attendanceSessions.sessionPublicCode,
        status: attendanceSessions.status,
        durationSeconds: attendanceSessions.durationSeconds,
        startedAt: attendanceSessions.startedAt,
        expiresAt: attendanceSessions.expiresAt,
        endedAt: attendanceSessions.endedAt,
        batchSubjectId: batchSubjects.id,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        batchCode: batches.code,
        batchName: batches.name,
        classroomCode: classrooms.code,
        classroomName: classrooms.name,
      })
      .from(attendanceSessions)
      .innerJoin(batchSubjects, eq(attendanceSessions.batchSubjectId, batchSubjects.id))
      .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
      .innerJoin(batches, eq(batchSubjects.batchId, batches.id))
      .leftJoin(classrooms, eq(attendanceSessions.classroomId, classrooms.id))
      .where(eq(attendanceSessions.teacherId, req.user.id))
      .orderBy(desc(attendanceSessions.startedAt))
      .limit(50);

    res.json({ sessions: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/teacher/review-queue
 * Lists attendance submissions (flagged, pending, or optionally all) for teacher's sessions
 * with independent verification signals (face, environment, liveness, device, QR).
 */
router.get('/review-queue', async (req, res, next) => {
  try {
    const statusFilter = z
      .enum(['pending', 'flagged', 'approved', 'rejected', 'all'])
      .default('flagged')
      .parse(req.query.status);

    const teacherSessions = await db
      .select({ id: attendanceSessions.id })
      .from(attendanceSessions)
      .where(eq(attendanceSessions.teacherId, req.user.id));

    if (teacherSessions.length === 0) {
      return res.json({ records: [] });
    }

    const sessionIds = teacherSessions.map((s) => s.id);
    const whereClause =
      statusFilter === 'all'
        ? inArray(attendanceRecords.sessionId, sessionIds)
        : and(
            inArray(attendanceRecords.sessionId, sessionIds),
            eq(attendanceRecords.status, statusFilter)
          );

    const rows = await db
      .select({
        id: attendanceRecords.id,
        sessionId: attendanceRecords.sessionId,
        studentId: attendanceRecords.studentId,
        studentName: users.fullName,
        studentEmail: users.email,
        rollNumber: students.rollNumber,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        batchCode: batches.code,
        status: attendanceRecords.status,
        submissionMethod: attendanceRecords.submissionMethod,
        qrValid: attendanceRecords.qrValid,
        deviceSignatureValid: attendanceRecords.deviceSignatureValid,
        faceMatched: attendanceRecords.faceMatched,
        faceConfidence: attendanceRecords.faceConfidence,
        environmentMatched: attendanceRecords.environmentMatched,
        environmentConfidence: attendanceRecords.environmentConfidence,
        livenessPassed: attendanceRecords.livenessPassed,
        livenessScore: attendanceRecords.livenessScore,
        livenessChallengeType: attendanceRecords.livenessChallengeType,
        riskLevel: attendanceRecords.riskLevel,
        riskFlags: attendanceRecords.riskFlags,
        evidenceReferenceId: attendanceRecords.evidenceReferenceId,
        reviewNotes: attendanceRecords.reviewNotes,
        submittedAt: attendanceRecords.submittedAt,
        reviewedAt: attendanceRecords.reviewedAt,
      })
      .from(attendanceRecords)
      .innerJoin(users, eq(attendanceRecords.studentId, users.id))
      .innerJoin(students, eq(attendanceRecords.studentId, students.userId))
      .innerJoin(attendanceSessions, eq(attendanceRecords.sessionId, attendanceSessions.id))
      .innerJoin(batchSubjects, eq(attendanceSessions.batchSubjectId, batchSubjects.id))
      .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
      .innerJoin(batches, eq(batchSubjects.batchId, batches.id))
      .where(whereClause)
      .orderBy(desc(attendanceRecords.submittedAt))
      .limit(150);

    res.json({
      records: rows.map((r) => ({
        ...r,
        hasEvidencePhoto: Boolean(r.evidenceReferenceId),
      })),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/teacher/attendance/:recordId/evidence
 * Decrypts and returns the temporary verification photo uploaded by a student for manual review.
 * Audited per Section 10 privacy controls.
 */
router.get('/attendance/:recordId/evidence', async (req, res, next) => {
  try {
    const recordId = z.string().uuid().parse(req.params.recordId);
    const record = await db.query.attendanceRecords.findFirst({
      where: eq(attendanceRecords.id, recordId),
    });
    if (!record) return res.status(404).json({ error: 'Attendance record not found' });

    const session = await db.query.attendanceSessions.findFirst({
      where: and(
        eq(attendanceSessions.id, record.sessionId),
        eq(attendanceSessions.teacherId, req.user.id)
      ),
    });
    if (!session) return res.status(403).json({ error: 'You do not own this attendance session.' });

    const evidence = await db.query.attendanceEvidence.findFirst({
      where: eq(attendanceEvidence.recordId, recordId),
    });
    if (!evidence || new Date(evidence.expiresAt) <= new Date()) {
      return res.status(404).json({ error: 'Verification photo is unavailable or has expired.' });
    }

    const base64 = decryptAESGCM(
      {
        ciphertext: evidence.encryptedImage,
        iv: evidence.iv,
        authTag: evidence.authTag,
      },
      env.EVIDENCE_ENCRYPTION_KEY
    );

    await logAudit({
      actorId: req.user.id,
      actorRole: 'teacher',
      action: 'FACULTY_VIEWED_EVIDENCE_PHOTO',
      entityType: 'attendance_record',
      entityId: recordId,
      metadata: { studentId: record.studentId, sessionId: record.sessionId },
      req,
    });

    res.json({
      dataUrl: `data:${evidence.mimeType};base64,${base64}`,
      expiresAt: evidence.expiresAt,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/teacher/attendance/:recordId/review
 * Faculty decision on a flagged/pending submission: approve or reject.
 */
router.post('/attendance/:recordId/review', async (req, res, next) => {
  try {
    const recordId = z.string().uuid().parse(req.params.recordId);
    const body = z
      .object({
        decision: z.enum(['approved', 'rejected']),
        reviewNotes: z.string().max(500).optional().nullable(),
        confirmInClassroom: z.boolean().optional().default(false),
      })
      .parse(req.body);

    const record = await db.query.attendanceRecords.findFirst({
      where: eq(attendanceRecords.id, recordId),
    });
    if (!record) return res.status(404).json({ error: 'Attendance record not found' });

    const session = await db.query.attendanceSessions.findFirst({
      where: and(
        eq(attendanceSessions.id, record.sessionId),
        eq(attendanceSessions.teacherId, req.user.id)
      ),
    });
    if (!session) return res.status(403).json({ error: 'You do not own this attendance session.' });

    const [updated] = await db
      .update(attendanceRecords)
      .set({
        status: body.decision,
        reviewedBy: req.user.id,
        reviewNotes: body.reviewNotes || null,
        reviewedAt: new Date(),
      })
      .where(eq(attendanceRecords.id, recordId))
      .returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'teacher',
      action: `FACULTY_REVIEW_${body.decision.toUpperCase()}`,
      entityType: 'attendance_record',
      entityId: recordId,
      metadata: { studentId: record.studentId, sessionId: record.sessionId, notes: body.reviewNotes },
      req,
    });

    const rlResult = await processFacultyFeedback({
      record,
      session,
      facultyDecision: body.decision,
      facultyId: req.user.id,
      confirmInClassroom: body.confirmInClassroom,
    });

    res.json({ record: updated, rlFeedback: rlResult });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/teacher/sessions/:sessionId/evidence-gallery
 * Returns all students who attempted attendance in a session along with their decrypted
 * verification photo (irrespective of approved/flagged/rejected) so faculty can review visually.
 */
router.get('/sessions/:sessionId/evidence-gallery', async (req, res, next) => {
  try {
    const sessionId = z.string().uuid().parse(req.params.sessionId);
    const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit || '20'), 10) || 20));

    const session = await db.query.attendanceSessions.findFirst({
      where: and(
        eq(attendanceSessions.id, sessionId),
        eq(attendanceSessions.teacherId, req.user.id)
      ),
    });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const recordsMeta = await db
      .select({
        recordId: attendanceRecords.id,
        studentId: attendanceRecords.studentId,
        studentName: users.fullName,
        studentEmail: users.email,
        rollNumber: students.rollNumber,
        status: attendanceRecords.status,
        submissionMethod: attendanceRecords.submissionMethod,
        faceConfidence: attendanceRecords.faceConfidence,
        environmentConfidence: attendanceRecords.environmentConfidence,
        livenessScore: attendanceRecords.livenessScore,
        riskLevel: attendanceRecords.riskLevel,
        riskFlags: attendanceRecords.riskFlags,
        submittedAt: attendanceRecords.submittedAt,
      })
      .from(attendanceRecords)
      .innerJoin(users, eq(attendanceRecords.studentId, users.id))
      .innerJoin(students, eq(attendanceRecords.studentId, students.userId))
      .where(eq(attendanceRecords.sessionId, sessionId))
      .orderBy(desc(attendanceRecords.submittedAt));

    const statusRank = { flagged: 0, pending: 1, rejected: 2, approved: 3 };
    const sortedMeta = [...recordsMeta].sort((a, b) => {
      const rankDiff = (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      return new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime();
    });

    const total = sortedMeta.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;
    const pageSlice = sortedMeta.slice(offset, offset + limit);
    const pageRecordIds = pageSlice.map((r) => r.recordId);

    const evidenceRows =
      pageRecordIds.length > 0
        ? await db
            .select()
            .from(attendanceEvidence)
            .where(inArray(attendanceEvidence.recordId, pageRecordIds))
        : [];
    const evidenceByRecord = new Map(evidenceRows.map((ev) => [ev.recordId, ev]));

    const now = new Date();
    const items = await Promise.all(
      pageSlice.map(async (r) => {
        let dataUrl = null;
        const ev = evidenceByRecord.get(r.recordId);
        if (ev && (!ev.expiresAt || new Date(ev.expiresAt) > now)) {
          try {
            const fullB64 = decryptAESGCM(
              { ciphertext: ev.encryptedImage, iv: ev.iv, authTag: ev.authTag },
              env.EVIDENCE_ENCRYPTION_KEY
            );
            const thumbB64 = await createThumbnailBase64(fullB64, { width: 360, quality: 68 });
            dataUrl = `data:image/jpeg;base64,${thumbB64}`;
          } catch {
            dataUrl = null;
          }
        }
        return {
          recordId: r.recordId,
          studentId: r.studentId,
          studentName: r.studentName,
          studentEmail: r.studentEmail,
          rollNumber: r.rollNumber,
          status: r.status,
          submissionMethod: r.submissionMethod,
          faceConfidence: r.faceConfidence,
          environmentConfidence: r.environmentConfidence,
          livenessScore: r.livenessScore,
          riskLevel: r.riskLevel,
          riskFlags: r.riskFlags,
          submittedAt: r.submittedAt,
          dataUrl,
        };
      })
    );

    await logAudit({
      actorId: req.user.id,
      actorRole: 'teacher',
      action: 'FACULTY_VIEWED_SESSION_EVIDENCE_GALLERY',
      entityType: 'attendance_session',
      entityId: sessionId,
      metadata: { recordCount: items.length, page, total },
      req,
    });

    res.json({
      items,
      pagination: { page, limit, total, totalPages },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/teacher/sessions/:sessionId/roster
 * Lists all students enrolled in the session's batch alongside their current attendance status.
 * Enables alternative/manual fallback attendance for genuine students who cannot pass automated checks.
 */
router.get('/sessions/:sessionId/roster', async (req, res, next) => {
  try {
    const sessionId = z.string().uuid().parse(req.params.sessionId);
    const session = await db.query.attendanceSessions.findFirst({
      where: and(eq(attendanceSessions.id, sessionId), eq(attendanceSessions.teacherId, req.user.id)),
    });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const allocation = await db.query.batchSubjects.findFirst({
      where: eq(batchSubjects.id, session.batchSubjectId),
    });

    const batchStudents = await db
      .select({
        studentId: users.id,
        fullName: users.fullName,
        email: users.email,
        rollNumber: students.rollNumber,
        alternativeVerificationMode: students.alternativeVerificationMode,
      })
      .from(students)
      .innerJoin(users, eq(students.userId, users.id))
      .where(eq(students.batchId, allocation.batchId))
      .orderBy(asc(students.rollNumber));

    const records = await db
      .select()
      .from(attendanceRecords)
      .where(eq(attendanceRecords.sessionId, sessionId));

    const recordMap = new Map(records.map((r) => [r.studentId, r]));

    const roster = batchStudents.map((st) => {
      const rec = recordMap.get(st.studentId);
      return {
        ...st,
        attendance: rec
          ? {
              ...rec,
              hasEvidencePhoto: Boolean(rec.evidenceReferenceId),
            }
          : null,
      };
    });

    res.json({ roster });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/teacher/sessions/:sessionId/manual-attendance
 * Manual/alternative attendance marking by faculty for students unable to use biometric verification.
 */
router.post('/sessions/:sessionId/manual-attendance', async (req, res, next) => {
  try {
    const sessionId = z.string().uuid().parse(req.params.sessionId);
    const body = z
      .object({
        studentId: z.string().uuid(),
        status: z.enum(['approved', 'rejected']),
        reason: z.string().min(3).max(400),
      })
      .parse(req.body);

    const session = await db.query.attendanceSessions.findFirst({
      where: and(eq(attendanceSessions.id, sessionId), eq(attendanceSessions.teacherId, req.user.id)),
    });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    // M5: Ensure student actually belongs to the session's batch
    const allocation = await db.query.batchSubjects.findFirst({
      where: eq(batchSubjects.id, session.batchSubjectId),
    });
    const enrolledStudent = allocation
      ? await db.query.students.findFirst({
          where: and(
            eq(students.userId, body.studentId),
            eq(students.batchId, allocation.batchId)
          ),
        })
      : null;
    if (!enrolledStudent) {
      return res.status(403).json({
        error: 'Student is not enrolled in this session batch.',
      });
    }

    const existingRecord = await db.query.attendanceRecords.findFirst({
      where: and(
        eq(attendanceRecords.sessionId, sessionId),
        eq(attendanceRecords.studentId, body.studentId)
      ),
    });

    const now = new Date();
    const [record] = await db
      .insert(attendanceRecords)
      .values({
        sessionId,
        studentId: body.studentId,
        status: body.status,
        submissionMethod: 'faculty_manual',
        qrValid: false,
        deviceSignatureValid: false,
        riskLevel: 'low',
        riskFlags: ['faculty_manual_alternative_verification'],
        reviewedBy: req.user.id,
        reviewNotes: body.reason,
        submittedAt: now,
        reviewedAt: now,
      })
      .onConflictDoUpdate({
        target: [attendanceRecords.sessionId, attendanceRecords.studentId],
        set: {
          status: body.status,
          submissionMethod: 'faculty_manual',
          reviewedBy: req.user.id,
          reviewNotes: body.reason,
          reviewedAt: now,
        },
      })
      .returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'teacher',
      action: 'FACULTY_MANUAL_ATTENDANCE',
      entityType: 'attendance_record',
      entityId: record.id,
      metadata: { sessionId, studentId: body.studentId, status: body.status, reason: body.reason },
      req,
    });

    const rlResult = existingRecord
      ? await processFacultyFeedback({
          record: existingRecord,
          session,
          facultyDecision: body.status,
          facultyId: req.user.id,
        })
      : null;

    res.json({ record, rlFeedback: rlResult });
  } catch (err) {
    next(err);
  }
});

export default router;
