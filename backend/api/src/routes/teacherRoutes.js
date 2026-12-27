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
import { eq, and, desc, asc, inArray, lte } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import {
  batchSubjects,
  batches,
  subjects,
  classrooms,
  calendarEvents,
  attendanceSessions,
  attendanceRecords,
  students,
  users,
  teachers,
} from '../db/schema.js';
import { authenticate, requireRole } from '../middleware/auth.js';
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
 * GET /api/v1/teacher/calendar/events
 * Returns calendar events previously synced from the teacher's Google Calendar.
 */
router.get('/calendar/events', async (req, res, next) => {
  try {
    const teacherProfile = await db.query.teachers.findFirst({
      where: eq(teachers.userId, req.user.id),
    });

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
    const liveEvents = await fetchTeacherGoogleCalendarEvents(req.user.id);
    const now = new Date();

    for (const ev of liveEvents) {
      await db
        .insert(calendarEvents)
        .values({
          teacherId: req.user.id,
          googleEventId: ev.googleEventId,
          summary: ev.summary,
          description: ev.description,
          location: ev.location,
          startTime: ev.startTime,
          endTime: ev.endTime,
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
            syncedAt: now,
          },
        });
    }

    await db
      .update(teachers)
      .set({ lastCalendarSyncAt: now, updatedAt: now })
      .where(eq(teachers.userId, req.user.id));

    await logAudit({
      actorId: req.user.id,
      actorRole: 'teacher',
      action: 'TEACHER_SYNCED_GOOGLE_CALENDAR',
      entityType: 'calendar',
      metadata: { syncedCount: liveEvents.length },
      req,
    });

    const stored = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.teacherId, req.user.id))
      .orderBy(asc(calendarEvents.startTime));

    res.json({ syncedCount: liveEvents.length, events: stored });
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
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'flagged';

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

    res.json({ records: rows });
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

    res.json({ record: updated });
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

    const roster = batchStudents.map((st) => ({
      ...st,
      attendance: recordMap.get(st.studentId) || null,
    }));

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

    res.json({ record });
  } catch (err) {
    next(err);
  }
});

export default router;
