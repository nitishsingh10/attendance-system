/**
 * @fileoverview Administrator Routes (exclusively for connect@nitishsingh.in).
 * Allows managing:
 * - Teachers (@pw.live allowlist & profile data)
 * - Batches
 * - Subjects and Batch-Subject-Teacher assignments
 * - Classrooms & Classroom Environment reference photos
 * - Student device replacement approvals
 * - Audit logs & platform metrics
 */
import express from 'express';
import { eq, and, gte, desc, asc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import {
  users,
  teachers,
  students,
  batches,
  subjects,
  batchSubjects,
  classrooms,
  classroomReferences,
  devices,
  deviceResetRequests,
  auditLogs,
  attendanceSessions,
  attendanceRecords,
  biometricTemplates,
  mlFeedbackEvents,
  scheduledClasses,
  announcements,
} from '../db/schema.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { logAudit } from '../services/auditService.js';
import {
  DEFAULT_SYSTEM_SETTINGS,
  getSystemSettings,
  updateSystemSettings,
} from '../services/systemSettingsService.js';
import { calibrateThresholdsFromFeedback } from '../services/mlFeedbackService.js';
import { env } from '../config/env.js';
import {
  enrollClassroomReference,
  deleteClassroomReference,
} from '../services/mlClientService.js';
import { validateUploadedImageBase64 } from '../services/imageValidationService.js';

const router = express.Router();
const largeUploadParser = express.json({ limit: '12mb' });

router.use(authenticate, requireRole('admin'));

// --- Dashboard Overview ---

router.get('/overview', async (_req, res, next) => {
  try {
    const [teacherCount] = await db
      .select({ count: sql`count(*)::int` })
      .from(teachers);
    const [studentCount] = await db
      .select({ count: sql`count(*)::int` })
      .from(students);
    const [batchCount] = await db
      .select({ count: sql`count(*)::int` })
      .from(batches);
    const [subjectCount] = await db
      .select({ count: sql`count(*)::int` })
      .from(subjects);
    const [classroomCount] = await db
      .select({ count: sql`count(*)::int` })
      .from(classrooms);
    const [pendingResets] = await db
      .select({ count: sql`count(*)::int` })
      .from(deviceResetRequests)
      .where(eq(deviceResetRequests.status, 'pending'));
    const [activeSessions] = await db
      .select({ count: sql`count(*)::int` })
      .from(attendanceSessions)
      .where(eq(attendanceSessions.status, 'active'));
    const [flaggedRecords] = await db
      .select({ count: sql`count(*)::int` })
      .from(attendanceRecords)
      .where(eq(attendanceRecords.status, 'flagged'));
    const [scheduledCount] = await db
      .select({ count: sql`count(*)::int` })
      .from(scheduledClasses)
      .where(
        and(
          gte(scheduledClasses.endTime, new Date()),
          sql`${scheduledClasses.status} <> 'cancelled'`
        )
      );
    const [announcementCount] = await db
      .select({ count: sql`count(*)::int` })
      .from(announcements)
      .where(eq(announcements.isActive, true));

    res.json({
      counts: {
        teachers: teacherCount.count,
        students: studentCount.count,
        batches: batchCount.count,
        subjects: subjectCount.count,
        classrooms: classroomCount.count,
        pendingDeviceResets: pendingResets.count,
        activeSessions: activeSessions.count,
        flaggedAttendance: flaggedRecords.count,
        scheduledClasses: scheduledCount.count,
        activeAnnouncements: announcementCount.count,
      },
    });
  } catch (err) {
    next(err);
  }
});

// --- Teachers Management (@pw.live) ---

router.get('/teachers', async (_req, res, next) => {
  try {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        isActive: users.isActive,
        avatarUrl: users.avatarUrl,
        employeeId: teachers.employeeId,
        department: teachers.department,
        designation: teachers.designation,
        phone: teachers.phone,
        calendarConnected: teachers.calendarConnected,
        lastCalendarSyncAt: teachers.lastCalendarSyncAt,
        createdAt: teachers.createdAt,
      })
      .from(teachers)
      .innerJoin(users, eq(teachers.userId, users.id))
      .orderBy(desc(teachers.createdAt));

    res.json({ teachers: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/teachers', async (req, res, next) => {
  try {
    const body = z
      .object({
        email: z.string().email(),
        fullName: z.string().min(2).max(120),
        employeeId: z.string().min(2).max(40),
        department: z.string().min(2).max(80),
        designation: z.string().max(80).optional().nullable(),
        phone: z.string().max(20).optional().nullable(),
      })
      .parse(req.body);

    const normalizedEmail = body.email.toLowerCase().trim();
    if (!env.ALLOW_OPEN_TEST_ROLES && !normalizedEmail.endsWith('@pw.live')) {
      return res.status(400).json({
        error: 'Teacher email must belong to the @pw.live domain.',
      });
    }

    const created = await db.transaction(async (tx) => {
      const [userRow] = await tx
        .insert(users)
        .values({
          email: normalizedEmail,
          role: 'teacher',
          fullName: body.fullName.trim(),
          registrationCompleted: true,
        })
        .returning();

      const [teacherRow] = await tx
        .insert(teachers)
        .values({
          userId: userRow.id,
          employeeId: body.employeeId.trim(),
          department: body.department.trim(),
          designation: body.designation?.trim() || null,
          phone: body.phone?.trim() || null,
          addedByAdminId: req.user.id,
        })
        .returning();

      return { ...userRow, ...teacherRow };
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_ADDED_TEACHER',
      entityType: 'teacher',
      entityId: created.id,
      metadata: { email: normalizedEmail, employeeId: body.employeeId },
      req,
    });

    res.status(201).json({ teacher: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/teachers/:id', async (req, res, next) => {
  try {
    const teacherId = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        fullName: z.string().min(2).max(120).optional(),
        department: z.string().min(2).max(80).optional(),
        designation: z.string().max(80).optional().nullable(),
        phone: z.string().max(20).optional().nullable(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);

    await db.transaction(async (tx) => {
      if (body.fullName !== undefined || body.isActive !== undefined) {
        await tx
          .update(users)
          .set({
            ...(body.fullName !== undefined ? { fullName: body.fullName.trim() } : {}),
            ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
            ...(body.isActive === false ? { tokenVersion: sql`${users.tokenVersion} + 1` } : {}),
            updatedAt: new Date(),
          })
          .where(eq(users.id, teacherId));
      }

      if (
        body.department !== undefined ||
        body.designation !== undefined ||
        body.phone !== undefined
      ) {
        await tx
          .update(teachers)
          .set({
            ...(body.department !== undefined ? { department: body.department.trim() } : {}),
            ...(body.designation !== undefined ? { designation: body.designation } : {}),
            ...(body.phone !== undefined ? { phone: body.phone } : {}),
            updatedAt: new Date(),
          })
          .where(eq(teachers.userId, teacherId));
      }
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_UPDATED_TEACHER',
      entityType: 'teacher',
      entityId: teacherId,
      metadata: body,
      req,
    });

    res.json({ message: 'Teacher updated successfully.' });
  } catch (err) {
    next(err);
  }
});

// --- Batches Management ---

router.get('/batches', async (_req, res, next) => {
  try {
    const rows = await db.select().from(batches).orderBy(asc(batches.code));
    res.json({ batches: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/batches', async (req, res, next) => {
  try {
    const body = z
      .object({
        code: z.string().min(2).max(40).trim(),
        name: z.string().min(2).max(120).trim(),
        program: z.string().min(2).max(120).trim(),
        academicYear: z.string().min(4).max(20).trim(),
        semester: z.coerce.number().int().min(1).max(12).default(1),
      })
      .parse(req.body);

    const [created] = await db
      .insert(batches)
      .values({
        ...body,
        code: body.code.toUpperCase(),
        createdBy: req.user.id,
      })
      .returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_CREATED_BATCH',
      entityType: 'batch',
      entityId: created.id,
      metadata: body,
      req,
    });

    res.status(201).json({ batch: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/batches/:id', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        name: z.string().min(2).max(120).optional(),
        program: z.string().min(2).max(120).optional(),
        academicYear: z.string().min(4).max(20).optional(),
        semester: z.coerce.number().int().min(1).max(12).optional(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);

    const [updated] = await db
      .update(batches)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(batches.id, id))
      .returning();

    if (!updated) return res.status(404).json({ error: 'Batch not found' });
    res.json({ batch: updated });
  } catch (err) {
    next(err);
  }
});

// --- Subjects & Batch-Subject Assignments ---

router.get('/subjects', async (_req, res, next) => {
  try {
    const rows = await db.select().from(subjects).orderBy(asc(subjects.code));
    res.json({ subjects: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/subjects', async (req, res, next) => {
  try {
    const body = z
      .object({
        code: z.string().min(2).max(30).trim(),
        name: z.string().min(2).max(150).trim(),
        description: z.string().max(500).optional().nullable(),
        credits: z.coerce.number().int().min(1).max(20).default(4),
        minAttendancePercent: z.coerce.number().int().min(1).max(100).default(75),
      })
      .parse(req.body);

    const [created] = await db
      .insert(subjects)
      .values({
        ...body,
        code: body.code.toUpperCase(),
        createdBy: req.user.id,
      })
      .returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_CREATED_SUBJECT',
      entityType: 'subject',
      entityId: created.id,
      metadata: body,
      req,
    });

    res.status(201).json({ subject: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/subjects/:id', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        code: z.string().min(2).max(30).trim().optional(),
        name: z.string().min(2).max(150).trim().optional(),
        description: z.string().max(500).optional().nullable(),
        credits: z.coerce.number().int().min(1).max(20).optional(),
        minAttendancePercent: z.coerce.number().int().min(1).max(100).optional(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);

    const [updated] = await db
      .update(subjects)
      .set({
        ...body,
        ...(body.code ? { code: body.code.toUpperCase() } : {}),
        updatedAt: new Date(),
      })
      .where(eq(subjects.id, id))
      .returning();

    if (!updated) return res.status(404).json({ error: 'Subject not found' });
    res.json({ subject: updated });
  } catch (err) {
    next(err);
  }
});

router.get('/batch-subjects', async (_req, res, next) => {
  try {
    const rows = await db
      .select({
        id: batchSubjects.id,
        batchId: batchSubjects.batchId,
        batchCode: batches.code,
        batchName: batches.name,
        subjectId: batchSubjects.subjectId,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        minAttendancePercent: subjects.minAttendancePercent,
        teacherId: batchSubjects.teacherId,
        teacherName: users.fullName,
        teacherEmail: users.email,
        academicTerm: batchSubjects.academicTerm,
        isActive: batchSubjects.isActive,
      })
      .from(batchSubjects)
      .innerJoin(batches, eq(batchSubjects.batchId, batches.id))
      .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
      .leftJoin(users, eq(batchSubjects.teacherId, users.id))
      .orderBy(asc(batches.code), asc(subjects.code));

    res.json({ batchSubjects: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/batch-subjects', async (req, res, next) => {
  try {
    const body = z
      .object({
        batchId: z.string().uuid(),
        subjectId: z.string().uuid(),
        teacherId: z.string().uuid().optional().nullable(),
        academicTerm: z.string().max(60).optional().nullable(),
      })
      .parse(req.body);

    const [created] = await db
      .insert(batchSubjects)
      .values(body)
      .returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_ASSIGNED_SUBJECT_TO_BATCH',
      entityType: 'batch_subject',
      entityId: created.id,
      metadata: body,
      req,
    });

    res.status(201).json({ batchSubject: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/batch-subjects/:id', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        teacherId: z.string().uuid().optional().nullable(),
        subjectId: z.string().uuid().optional(),
        batchId: z.string().uuid().optional(),
        academicTerm: z.string().max(60).optional().nullable(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);

    const [updated] = await db
      .update(batchSubjects)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(batchSubjects.id, id))
      .returning();

    if (!updated) return res.status(404).json({ error: 'Batch-subject mapping not found' });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_UPDATED_BATCH_SUBJECT',
      entityType: 'batch_subject',
      entityId: id,
      metadata: body,
      req,
    });

    res.json({ batchSubject: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/batch-subjects/:id', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    await db.delete(batchSubjects).where(eq(batchSubjects.id, id));
    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_REMOVED_BATCH_SUBJECT',
      entityType: 'batch_subject',
      entityId: id,
      req,
    });
    res.json({ message: 'Subject removed from batch.' });
  } catch (err) {
    next(err);
  }
});

// --- Classrooms & Reference Dataset Management ---

router.get('/classrooms', async (_req, res, next) => {
  try {
    const list = await db.select().from(classrooms).orderBy(asc(classrooms.code));
    const refs = await db.select().from(classroomReferences).orderBy(desc(classroomReferences.createdAt));
    res.json({ classrooms: list, references: refs });
  } catch (err) {
    next(err);
  }
});

router.post('/classrooms', async (req, res, next) => {
  try {
    const body = z
      .object({
        code: z.string().min(2).max(40).trim(),
        name: z.string().min(2).max(120).trim(),
        building: z.string().max(80).optional().nullable(),
        floor: z.string().max(30).optional().nullable(),
        capacity: z.coerce.number().int().positive().optional().nullable(),
        latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
        longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
        geofenceRadiusMeters: z.coerce.number().int().min(30).max(3000).optional(),
      })
      .parse(req.body);

    const [created] = await db
      .insert(classrooms)
      .values({ ...body, code: body.code.toUpperCase() })
      .returning();

    res.status(201).json({ classroom: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/classrooms/:id/geofence', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        latitude: z.number().min(-90).max(90).nullable(),
        longitude: z.number().min(-180).max(180).nullable(),
        geofenceRadiusMeters: z.number().int().min(30).max(3000).optional(),
      })
      .parse(req.body);

    const [updated] = await db
      .update(classrooms)
      .set({
        latitude: body.latitude,
        longitude: body.longitude,
        ...(body.geofenceRadiusMeters !== undefined
          ? { geofenceRadiusMeters: body.geofenceRadiusMeters }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(classrooms.id, id))
      .returning();

    if (!updated) return res.status(404).json({ error: 'Classroom not found' });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_UPDATED_CLASSROOM_GEOFENCE',
      entityType: 'classroom',
      entityId: id,
      metadata: {
        latitude: updated.latitude,
        longitude: updated.longitude,
        geofenceRadiusMeters: updated.geofenceRadiusMeters,
      },
      req,
    });

    res.json({ classroom: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/classrooms/:id/references', largeUploadParser, async (req, res, next) => {
  try {
    const classroomId = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        imageBase64: z.string().min(100),
        angleLabel: z.string().min(2).max(60),
        lightingCondition: z.string().max(60).optional().default('normal'),
      })
      .parse(req.body);

    const imgCheck = await validateUploadedImageBase64(body.imageBase64, {
      minWidth: 320,
      minHeight: 320,
    });
    if (!imgCheck.ok) {
      return res.status(400).json({ error: 'Invalid photo' });
    }

    const classroom = await db.query.classrooms.findFirst({
      where: eq(classrooms.id, classroomId),
    });
    if (!classroom) return res.status(404).json({ error: 'Classroom not found' });

    const mlRes = await enrollClassroomReference({
      classroomId,
      imageBase64: body.imageBase64,
      angleLabel: body.angleLabel,
      lightingCondition: body.lightingCondition,
    });

    const [refRow] = await db
      .insert(classroomReferences)
      .values({
        classroomId,
        mlReferenceId: mlRes.reference_id,
        angleLabel: body.angleLabel,
        lightingCondition: body.lightingCondition,
        uploadedBy: req.user.id,
      })
      .returning();

    await db
      .update(classrooms)
      .set({
        referencePhotoCount: mlRes.total_references,
        mlProfileReady: mlRes.total_references > 0,
        updatedAt: new Date(),
      })
      .where(eq(classrooms.id, classroomId));

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_ADDED_CLASSROOM_REFERENCE',
      entityType: 'classroom',
      entityId: classroomId,
      metadata: { angleLabel: body.angleLabel, referenceId: mlRes.reference_id },
      req,
    });

    res.status(201).json({ reference: refRow, totalReferences: mlRes.total_references });
  } catch (err) {
    next(err);
  }
});

router.delete('/classrooms/:id/references/:refId', async (req, res, next) => {
  try {
    const classroomId = z.string().uuid().parse(req.params.id);
    const refId = z.string().uuid().parse(req.params.refId);

    const refRow = await db.query.classroomReferences.findFirst({
      where: eq(classroomReferences.id, refId),
    });
    if (!refRow || refRow.classroomId !== classroomId) {
      return res.status(404).json({ error: 'Reference not found' });
    }

    await deleteClassroomReference({
      classroomId,
      referenceId: refRow.mlReferenceId,
    }).catch(() => null);

    await db.delete(classroomReferences).where(eq(classroomReferences.id, refId));
    const remaining = await db
      .select({ count: sql`count(*)::int` })
      .from(classroomReferences)
      .where(eq(classroomReferences.classroomId, classroomId));
    const count = remaining[0]?.count ?? 0;

    await db
      .update(classrooms)
      .set({
        referencePhotoCount: count,
        mlProfileReady: count > 0,
        updatedAt: new Date(),
      })
      .where(eq(classrooms.id, classroomId));

    res.json({ message: 'Classroom reference deleted.', totalReferences: count });
  } catch (err) {
    next(err);
  }
});

// --- Students & Device Replacement Governance ---

router.get('/students', async (_req, res, next) => {
  try {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        rollNumber: students.rollNumber,
        batchCode: batches.code,
        batchName: batches.name,
        faceEnrolled: students.faceEnrolled,
        biometricConsentGiven: students.biometricConsentGiven,
        alternativeVerificationMode: students.alternativeVerificationMode,
        verifiedAt: students.verifiedAt,
      })
      .from(students)
      .innerJoin(users, eq(students.userId, users.id))
      .innerJoin(batches, eq(students.batchId, batches.id))
      .orderBy(asc(students.rollNumber));

    res.json({ students: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/admin/students/:id/reset-biometrics
 * Resets a student's locked facial template so they can re-enroll in the mobile app.
 */
router.post('/students/:id/reset-biometrics', async (req, res, next) => {
  try {
    const studentId = z.string().uuid().parse(req.params.id);
    const studentRow = await db.query.students.findFirst({
      where: eq(students.userId, studentId),
    });
    if (!studentRow) {
      return res.status(404).json({ error: 'Student not found' });
    }

    await db.transaction(async (tx) => {
      await tx.delete(biometricTemplates).where(eq(biometricTemplates.studentId, studentId));
      await tx
        .update(students)
        .set({
          faceEnrolled: false,
          faceEnrolledAt: null,
          updatedAt: new Date(),
        })
        .where(eq(students.userId, studentId));
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_RESET_STUDENT_BIOMETRICS',
      entityType: 'student',
      entityId: studentId,
      req,
    });

    res.json({ message: 'Student biometric enrollment reset. Student can now re-enroll once.' });
  } catch (err) {
    next(err);
  }
});

router.get('/device-requests', async (_req, res, next) => {
  try {
    const rows = await db
      .select({
        id: deviceResetRequests.id,
        studentId: deviceResetRequests.studentId,
        studentName: users.fullName,
        studentEmail: users.email,
        oldDeviceId: deviceResetRequests.oldDeviceId,
        reason: deviceResetRequests.reason,
        status: deviceResetRequests.status,
        reviewNotes: deviceResetRequests.reviewNotes,
        createdAt: deviceResetRequests.createdAt,
        reviewedAt: deviceResetRequests.reviewedAt,
      })
      .from(deviceResetRequests)
      .innerJoin(users, eq(deviceResetRequests.studentId, users.id))
      .orderBy(desc(deviceResetRequests.createdAt));

    res.json({ requests: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/device-requests/:id/review', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        decision: z.enum(['approved', 'rejected']),
        reviewNotes: z.string().max(500).optional().nullable(),
      })
      .parse(req.body);

    const requestRow = await db.query.deviceResetRequests.findFirst({
      where: eq(deviceResetRequests.id, id),
    });
    if (!requestRow) return res.status(404).json({ error: 'Device reset request not found' });
    if (requestRow.status !== 'pending') {
      return res.status(400).json({ error: 'Request has already been reviewed.' });
    }

    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(deviceResetRequests)
        .set({
          status: body.decision,
          reviewedBy: req.user.id,
          reviewNotes: body.reviewNotes || null,
          reviewedAt: now,
        })
        .where(eq(deviceResetRequests.id, id));

      if (body.decision === 'approved') {
        // Revoke all active devices for this student so they can register a new device
        await tx
          .update(devices)
          .set({
            status: 'revoked',
            revokedAt: now,
            revokedReason: `Admin approved replacement: ${body.reviewNotes || requestRow.reason}`,
          })
          .where(eq(devices.studentId, requestRow.studentId));
      }
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: `ADMIN_DEVICE_RESET_${body.decision.toUpperCase()}`,
      entityType: 'device_reset_request',
      entityId: id,
      metadata: { studentId: requestRow.studentId },
      req,
    });

    res.json({ message: `Device replacement request ${body.decision}.` });
  } catch (err) {
    next(err);
  }
});

// --- Audit Logs ---

router.get('/audit-logs', async (req, res, next) => {
  try {
    const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 50));
    const logs = await db
      .select({
        id: auditLogs.id,
        actorId: auditLogs.actorId,
        actorRole: auditLogs.actorRole,
        actorEmail: users.email,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        metadata: auditLogs.metadata,
        ipAddress: auditLogs.ipAddress,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.actorId, users.id))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);

    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

// --- ML Verification & RL Self-Training Runtime Controls ---

router.get('/ml-settings', async (_req, res, next) => {
  try {
    const settings = await getSystemSettings();

    const [feedbackSummary] = await db
      .select({
        totalEvents: sql`count(*)::int`,
        approvedByFaculty: sql`count(*) filter (where ${mlFeedbackEvents.facultyDecision} = 'approved')::int`,
        rejectedByFaculty: sql`count(*) filter (where ${mlFeedbackEvents.facultyDecision} = 'rejected')::int`,
        falseAccepts: sql`count(*) filter (where ${mlFeedbackEvents.initialStatus} = 'approved' and ${mlFeedbackEvents.facultyDecision} = 'rejected')::int`,
        recoveredBorderlines: sql`count(*) filter (where ${mlFeedbackEvents.initialStatus} in ('flagged', 'pending', 'rejected') and ${mlFeedbackEvents.facultyDecision} = 'approved')::int`,
        templatesAdapted: sql`count(*) filter (where ${mlFeedbackEvents.templateUpdated} = true)::int`,
        classroomRefsAdded: sql`count(*) filter (where ${mlFeedbackEvents.classroomUpdated} = true)::int`,
        avgReward: sql`coalesce(avg(${mlFeedbackEvents.reward}), 0)::float`,
      })
      .from(mlFeedbackEvents);

    const [biometricCount] = await db
      .select({
        enrolledTemplates: sql`count(*)::int`,
      })
      .from(biometricTemplates);

    const recentEvents = await db
      .select({
        id: mlFeedbackEvents.id,
        studentId: mlFeedbackEvents.studentId,
        studentName: users.fullName,
        studentEmail: users.email,
        initialStatus: mlFeedbackEvents.initialStatus,
        facultyDecision: mlFeedbackEvents.facultyDecision,
        reward: mlFeedbackEvents.reward,
        faceConfidence: mlFeedbackEvents.faceConfidence,
        environmentConfidence: mlFeedbackEvents.environmentConfidence,
        livenessScore: mlFeedbackEvents.livenessScore,
        templateUpdated: mlFeedbackEvents.templateUpdated,
        classroomUpdated: mlFeedbackEvents.classroomUpdated,
        createdAt: mlFeedbackEvents.createdAt,
      })
      .from(mlFeedbackEvents)
      .leftJoin(users, eq(mlFeedbackEvents.studentId, users.id))
      .orderBy(desc(mlFeedbackEvents.createdAt))
      .limit(15);

    res.json({
      settings,
      stats: {
        ...(feedbackSummary || {
          totalEvents: 0,
          approvedByFaculty: 0,
          rejectedByFaculty: 0,
          falseAccepts: 0,
          recoveredBorderlines: 0,
          templatesAdapted: 0,
          classroomRefsAdded: 0,
          avgReward: 0,
        }),
        enrolledTemplates: biometricCount?.enrolledTemplates || 0,
      },
      recentEvents,
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/ml-settings', async (req, res, next) => {
  try {
    const body = z
      .object({
        mlVerificationEnabled: z.boolean().optional(),
        mlSelfTrainingEnabled: z.boolean().optional(),
        rotatingQrRequired: z.boolean().optional(),
        geofenceRequired: z.boolean().optional(),
        ultrasonicRequired: z.boolean().optional(),
        campusLatitude: z.number().min(-90).max(90).nullable().optional(),
        campusLongitude: z.number().min(-180).max(180).nullable().optional(),
        campusRadiusMeters: z.number().int().min(50).max(5000).optional(),
        faceStrongThreshold: z.number().min(0.25).max(0.75).optional(),
        faceBorderlineThreshold: z.number().min(0.15).max(0.65).optional(),
        faceHardMismatchThreshold: z.number().min(0.05).max(0.45).optional(),
        envContextThreshold: z.number().min(0.25).max(0.85).optional(),
        livenessPassThreshold: z.number().min(0.3).max(0.9).optional(),
      })
      .parse(req.body);

    const updated = await updateSystemSettings(body, req.user.id);

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_UPDATED_ML_SETTINGS',
      entityType: 'system_settings',
      entityId: 'global',
      metadata: {
        mlVerificationEnabled: updated.mlVerificationEnabled,
        mlSelfTrainingEnabled: updated.mlSelfTrainingEnabled,
        rotatingQrRequired: updated.rotatingQrRequired,
        geofenceRequired: updated.geofenceRequired,
        ultrasonicRequired: updated.ultrasonicRequired,
        campusRadiusMeters: updated.campusRadiusMeters,
      },
      req,
    });

    res.json({ settings: updated });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/admin/geocode?q=<place name | Google Maps URL | lat,lng>
 * Resolves a college/campus place query into candidate coordinates so Admin can set
 * an approximate geofence zone without relying on browser geolocation.
 */
router.get('/geocode', async (req, res, next) => {
  try {
    const q = z.string().min(2).max(240).trim().parse(req.query.q);

    // 1. Direct support for Google Maps URLs (@lat,lng / !3dlat!4dlng / q=lat,lng) or raw "lat, lng"
    const coordMatch =
      q.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) ||
      q.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ||
      q.match(/[?&](?:q|ll|center)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) ||
      q.match(/^\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s*$/);

    if (coordMatch) {
      const latitude = Number(coordMatch[1]);
      const longitude = Number(coordMatch[2]);
      if (
        Number.isFinite(latitude) &&
        Number.isFinite(longitude) &&
        latitude >= -90 &&
        latitude <= 90 &&
        longitude >= -180 &&
        longitude <= 180
      ) {
        return res.json({
          results: [
            {
              label: `Coordinates (${latitude.toFixed(6)}, ${longitude.toFixed(6)})`,
              latitude,
              longitude,
            },
          ],
        });
      }
    }

    // 2. Lookup place/campus name via OpenStreetMap Nominatim
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`;
    const geoRes = await fetch(url, {
      headers: {
        'User-Agent': 'PW-Attendance-Admin/1.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!geoRes.ok) {
      return res.status(502).json({ error: 'Location search service unavailable. Enter coordinates or paste a Google Maps link.' });
    }

    const rawList = await geoRes.json();
    const results = (Array.isArray(rawList) ? rawList : [])
      .map((item) => ({
        label: String(item.display_name || ''),
        latitude: Number(item.lat),
        longitude: Number(item.lon),
      }))
      .filter((r) => r.label && Number.isFinite(r.latitude) && Number.isFinite(r.longitude));

    res.json({ results });
  } catch (err) {
    next(err);
  }
});

router.post('/ml-settings/calibrate', async (req, res, next) => {
  try {
    const result = await calibrateThresholdsFromFeedback();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_CALIBRATED_ML_THRESHOLDS',
      entityType: 'system_settings',
      entityId: 'global',
      metadata: { calibrated: result.calibrated, eventsProcessed: result.eventsProcessed || 0 },
      req,
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/ml-settings/reset-thresholds', async (req, res, next) => {
  try {
    const updated = await updateSystemSettings(
      {
        faceStrongThreshold: DEFAULT_SYSTEM_SETTINGS.faceStrongThreshold,
        faceBorderlineThreshold: DEFAULT_SYSTEM_SETTINGS.faceBorderlineThreshold,
        faceHardMismatchThreshold: DEFAULT_SYSTEM_SETTINGS.faceHardMismatchThreshold,
        envContextThreshold: DEFAULT_SYSTEM_SETTINGS.envContextThreshold,
        livenessPassThreshold: DEFAULT_SYSTEM_SETTINGS.livenessPassThreshold,
      },
      req.user.id
    );

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_RESET_ML_THRESHOLDS',
      entityType: 'system_settings',
      entityId: 'global',
      req,
    });

    res.json({ settings: updated });
  } catch (err) {
    next(err);
  }
});

// --- Student Directory & Policy Controls ---

router.get('/students', async (_req, res, next) => {
  try {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        isActive: users.isActive,
        registrationCompleted: users.registrationCompleted,
        rollNumber: students.rollNumber,
        batchId: students.batchId,
        batchCode: batches.code,
        batchName: batches.name,
        faceEnrolled: students.faceEnrolled,
        alternativeVerificationMode: students.alternativeVerificationMode,
        calendarConnected: students.calendarConnected,
        createdAt: users.createdAt,
        activeDeviceCount: sql`(
          SELECT count(*)::int FROM devices d
          WHERE d.user_id = ${users.id} AND d.status = 'active'
        )`,
      })
      .from(students)
      .innerJoin(users, eq(students.userId, users.id))
      .leftJoin(batches, eq(students.batchId, batches.id))
      .orderBy(asc(batches.code), asc(students.rollNumber));

    res.json({ students: rows });
  } catch (err) {
    next(err);
  }
});

router.patch('/students/:id', async (req, res, next) => {
  try {
    const studentUserId = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        isActive: z.boolean().optional(),
        alternativeVerificationMode: z.boolean().optional(),
        batchId: z.string().uuid().optional(),
      })
      .parse(req.body);

    const existingStudent = await db.query.students.findFirst({
      where: eq(students.userId, studentUserId),
    });
    if (!existingStudent) {
      return res.status(404).json({ error: 'Student not found' });
    }

    if (body.batchId) {
      const targetBatch = await db.query.batches.findFirst({
        where: eq(batches.id, body.batchId),
      });
      if (!targetBatch) {
        return res.status(404).json({ error: 'Target batch not found' });
      }
    }

    const now = new Date();
    if (body.isActive !== undefined) {
      await db
        .update(users)
        .set({ isActive: body.isActive, updatedAt: now })
        .where(eq(users.id, studentUserId));
    }
    if (body.alternativeVerificationMode !== undefined || body.batchId !== undefined) {
      await db
        .update(students)
        .set({
          ...(body.alternativeVerificationMode !== undefined
            ? { alternativeVerificationMode: body.alternativeVerificationMode }
            : {}),
          ...(body.batchId !== undefined ? { batchId: body.batchId } : {}),
          updatedAt: now,
        })
        .where(eq(students.userId, studentUserId));
    }

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_UPDATED_STUDENT',
      entityType: 'student',
      entityId: studentUserId,
      metadata: body,
      req,
    });

    res.json({ updated: true });
  } catch (err) {
    next(err);
  }
});

// --- Class Scheduling & Time Changes ---

router.get('/schedules', async (req, res, next) => {
  try {
    const includePast = req.query.includePast === 'true';
    const batchIdFilter = typeof req.query.batchId === 'string' && req.query.batchId ? req.query.batchId : null;
    const statusFilter = typeof req.query.status === 'string' && req.query.status ? req.query.status : null;

    const conditions = [];
    if (!includePast) {
      conditions.push(gte(scheduledClasses.endTime, new Date(Date.now() - 24 * 3600 * 1000)));
    }
    if (batchIdFilter) {
      conditions.push(eq(batchSubjects.batchId, z.string().uuid().parse(batchIdFilter)));
    }
    if (statusFilter) {
      conditions.push(eq(scheduledClasses.status, statusFilter));
    }

    const rows = await db
      .select({
        id: scheduledClasses.id,
        batchSubjectId: scheduledClasses.batchSubjectId,
        batchId: batches.id,
        batchCode: batches.code,
        batchName: batches.name,
        subjectId: subjects.id,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        teacherId: users.id,
        teacherName: users.fullName,
        teacherEmail: users.email,
        classroomId: classrooms.id,
        classroomCode: classrooms.code,
        classroomName: classrooms.name,
        title: scheduledClasses.title,
        notes: scheduledClasses.notes,
        startTime: scheduledClasses.startTime,
        endTime: scheduledClasses.endTime,
        status: scheduledClasses.status,
        createdAt: scheduledClasses.createdAt,
        updatedAt: scheduledClasses.updatedAt,
      })
      .from(scheduledClasses)
      .innerJoin(batchSubjects, eq(scheduledClasses.batchSubjectId, batchSubjects.id))
      .innerJoin(batches, eq(batchSubjects.batchId, batches.id))
      .innerJoin(subjects, eq(batchSubjects.subjectId, subjects.id))
      .leftJoin(users, eq(batchSubjects.teacherId, users.id))
      .leftJoin(classrooms, eq(scheduledClasses.classroomId, classrooms.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(scheduledClasses.startTime));

    res.json({ schedules: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/schedules', async (req, res, next) => {
  try {
    const body = z
      .object({
        batchSubjectId: z.string().uuid(),
        classroomId: z.string().uuid().nullable().optional(),
        title: z.string().max(140).nullable().optional(),
        notes: z.string().max(500).nullable().optional(),
        startTime: z.string().datetime({ offset: true }).or(z.string().min(10)),
        endTime: z.string().datetime({ offset: true }).or(z.string().min(10)),
        repeatWeeks: z.number().int().min(1).max(16).optional(),
      })
      .parse(req.body);

    const start = new Date(body.startTime);
    const end = new Date(body.endTime);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return res.status(400).json({ error: 'Invalid startTime or endTime.' });
    }
    if (end.getTime() <= start.getTime()) {
      return res.status(400).json({ error: 'Class end time must be after start time.' });
    }
    if (end.getTime() - start.getTime() > 8 * 3600 * 1000) {
      return res.status(400).json({ error: 'Single class slot cannot exceed 8 hours.' });
    }

    const allocation = await db.query.batchSubjects.findFirst({
      where: eq(batchSubjects.id, body.batchSubjectId),
    });
    if (!allocation) {
      return res.status(404).json({ error: 'Batch-Subject assignment not found.' });
    }

    if (body.classroomId) {
      const room = await db.query.classrooms.findFirst({
        where: eq(classrooms.id, body.classroomId),
      });
      if (!room) {
        return res.status(404).json({ error: 'Classroom not found.' });
      }
    }

    const weeks = body.repeatWeeks ?? 1;
    const weekMs = 7 * 24 * 3600 * 1000;
    const rowsToInsert = Array.from({ length: weeks }, (_, idx) => ({
      batchSubjectId: body.batchSubjectId,
      classroomId: body.classroomId || null,
      title: body.title?.trim() || null,
      notes: body.notes?.trim() || null,
      startTime: new Date(start.getTime() + idx * weekMs),
      endTime: new Date(end.getTime() + idx * weekMs),
      status: 'scheduled',
      createdBy: req.user.id,
    }));

    const created = await db.insert(scheduledClasses).values(rowsToInsert).returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_SCHEDULED_CLASS',
      entityType: 'scheduled_class',
      entityId: created[0]?.id || null,
      metadata: {
        batchSubjectId: body.batchSubjectId,
        classroomId: body.classroomId || null,
        count: created.length,
        startTime: start.toISOString(),
        endTime: end.toISOString(),
      },
      req,
    });

    res.status(201).json({ schedules: created, count: created.length });
  } catch (err) {
    next(err);
  }
});

router.patch('/schedules/:id', async (req, res, next) => {
  try {
    const scheduleId = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        batchSubjectId: z.string().uuid().optional(),
        classroomId: z.string().uuid().nullable().optional(),
        title: z.string().max(140).nullable().optional(),
        notes: z.string().max(500).nullable().optional(),
        startTime: z.string().min(10).optional(),
        endTime: z.string().min(10).optional(),
        status: z.enum(['scheduled', 'rescheduled', 'cancelled']).optional(),
      })
      .parse(req.body);

    const existing = await db.query.scheduledClasses.findFirst({
      where: eq(scheduledClasses.id, scheduleId),
    });
    if (!existing) {
      return res.status(404).json({ error: 'Scheduled class not found.' });
    }

    const nextStart = body.startTime ? new Date(body.startTime) : new Date(existing.startTime);
    const nextEnd = body.endTime ? new Date(body.endTime) : new Date(existing.endTime);
    if (Number.isNaN(nextStart.getTime()) || Number.isNaN(nextEnd.getTime())) {
      return res.status(400).json({ error: 'Invalid startTime or endTime.' });
    }
    if (nextEnd.getTime() <= nextStart.getTime()) {
      return res.status(400).json({ error: 'Class end time must be after start time.' });
    }
    if (nextEnd.getTime() - nextStart.getTime() > 8 * 3600 * 1000) {
      return res.status(400).json({ error: 'Single class slot cannot exceed 8 hours.' });
    }

    if (body.batchSubjectId) {
      const allocation = await db.query.batchSubjects.findFirst({
        where: eq(batchSubjects.id, body.batchSubjectId),
      });
      if (!allocation) {
        return res.status(404).json({ error: 'Batch-Subject assignment not found.' });
      }
    }

    if (body.classroomId) {
      const room = await db.query.classrooms.findFirst({
        where: eq(classrooms.id, body.classroomId),
      });
      if (!room) {
        return res.status(404).json({ error: 'Classroom not found.' });
      }
    }

    const timeChanged =
      nextStart.getTime() !== new Date(existing.startTime).getTime() ||
      nextEnd.getTime() !== new Date(existing.endTime).getTime();

    const nextStatus =
      body.status ?? (timeChanged && existing.status !== 'cancelled' ? 'rescheduled' : existing.status);

    const [updated] = await db
      .update(scheduledClasses)
      .set({
        ...(body.batchSubjectId !== undefined ? { batchSubjectId: body.batchSubjectId } : {}),
        ...(body.classroomId !== undefined ? { classroomId: body.classroomId } : {}),
        ...(body.title !== undefined ? { title: body.title?.trim() || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes?.trim() || null } : {}),
        startTime: nextStart,
        endTime: nextEnd,
        status: nextStatus,
        updatedAt: new Date(),
      })
      .where(eq(scheduledClasses.id, scheduleId))
      .returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_UPDATED_CLASS_SCHEDULE',
      entityType: 'scheduled_class',
      entityId: scheduleId,
      metadata: {
        previousStart: existing.startTime,
        nextStart: nextStart.toISOString(),
        previousEnd: existing.endTime,
        nextEnd: nextEnd.toISOString(),
        status: nextStatus,
      },
      req,
    });

    res.json({ schedule: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/schedules/:id', async (req, res, next) => {
  try {
    const scheduleId = z.string().uuid().parse(req.params.id);
    const [deleted] = await db
      .delete(scheduledClasses)
      .where(eq(scheduledClasses.id, scheduleId))
      .returning({ id: scheduledClasses.id, batchSubjectId: scheduledClasses.batchSubjectId });

    if (!deleted) {
      return res.status(404).json({ error: 'Scheduled class not found.' });
    }

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_DELETED_CLASS_SCHEDULE',
      entityType: 'scheduled_class',
      entityId: scheduleId,
      req,
    });

    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// --- Campus Announcements ---

router.get('/announcements', async (_req, res, next) => {
  try {
    const rows = await db
      .select({
        id: announcements.id,
        title: announcements.title,
        message: announcements.message,
        priority: announcements.priority,
        targetAudience: announcements.targetAudience,
        targetBatchId: announcements.targetBatchId,
        targetBatchCode: batches.code,
        targetBatchName: batches.name,
        isPinned: announcements.isPinned,
        isActive: announcements.isActive,
        expiresAt: announcements.expiresAt,
        createdAt: announcements.createdAt,
        updatedAt: announcements.updatedAt,
        createdByName: users.fullName,
      })
      .from(announcements)
      .leftJoin(batches, eq(announcements.targetBatchId, batches.id))
      .leftJoin(users, eq(announcements.createdBy, users.id))
      .orderBy(desc(announcements.isPinned), desc(announcements.createdAt));

    res.json({ announcements: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/announcements', async (req, res, next) => {
  try {
    const body = z
      .object({
        title: z.string().min(2).max(160),
        message: z.string().min(2).max(2000),
        priority: z.enum(['normal', 'important', 'urgent']).optional(),
        targetAudience: z.enum(['all', 'students', 'teachers']).optional(),
        targetBatchId: z.string().uuid().nullable().optional(),
        isPinned: z.boolean().optional(),
        expiresAt: z.string().nullable().optional(),
      })
      .parse(req.body);

    const targetBatchId =
      body.targetAudience === 'teachers' ? null : body.targetBatchId || null;

    if (targetBatchId) {
      const batch = await db.query.batches.findFirst({ where: eq(batches.id, targetBatchId) });
      if (!batch) {
        return res.status(404).json({ error: 'Target batch not found.' });
      }
    }

    let parsedExpiry = null;
    if (body.expiresAt) {
      parsedExpiry = new Date(body.expiresAt);
      if (Number.isNaN(parsedExpiry.getTime())) {
        return res.status(400).json({ error: 'Invalid expiry date.' });
      }
    }

    const [created] = await db
      .insert(announcements)
      .values({
        title: body.title.trim(),
        message: body.message.trim(),
        priority: body.priority || 'normal',
        targetAudience: body.targetAudience || 'all',
        targetBatchId,
        isPinned: Boolean(body.isPinned),
        isActive: true,
        expiresAt: parsedExpiry,
        createdBy: req.user.id,
      })
      .returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_CREATED_ANNOUNCEMENT',
      entityType: 'announcement',
      entityId: created.id,
      metadata: {
        title: created.title,
        priority: created.priority,
        targetAudience: created.targetAudience,
        targetBatchId: created.targetBatchId,
      },
      req,
    });

    res.status(201).json({ announcement: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/announcements/:id', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({
        title: z.string().min(2).max(160).optional(),
        message: z.string().min(2).max(2000).optional(),
        priority: z.enum(['normal', 'important', 'urgent']).optional(),
        targetAudience: z.enum(['all', 'students', 'teachers']).optional(),
        targetBatchId: z.string().uuid().nullable().optional(),
        isPinned: z.boolean().optional(),
        isActive: z.boolean().optional(),
        expiresAt: z.string().nullable().optional(),
      })
      .parse(req.body);

    const existing = await db.query.announcements.findFirst({
      where: eq(announcements.id, id),
    });
    if (!existing) {
      return res.status(404).json({ error: 'Announcement not found.' });
    }

    let parsedExpiry;
    if (body.expiresAt !== undefined) {
      if (body.expiresAt === null || body.expiresAt === '') {
        parsedExpiry = null;
      } else {
        parsedExpiry = new Date(body.expiresAt);
        if (Number.isNaN(parsedExpiry.getTime())) {
          return res.status(400).json({ error: 'Invalid expiry date.' });
        }
      }
    }

    const nextAudience = body.targetAudience ?? existing.targetAudience;
    const nextBatchId =
      nextAudience === 'teachers'
        ? null
        : body.targetBatchId !== undefined
          ? body.targetBatchId
          : existing.targetBatchId;

    const [updated] = await db
      .update(announcements)
      .set({
        ...(body.title !== undefined ? { title: body.title.trim() } : {}),
        ...(body.message !== undefined ? { message: body.message.trim() } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        targetAudience: nextAudience,
        targetBatchId: nextBatchId,
        ...(body.isPinned !== undefined ? { isPinned: body.isPinned } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        ...(parsedExpiry !== undefined ? { expiresAt: parsedExpiry } : {}),
        updatedAt: new Date(),
      })
      .where(eq(announcements.id, id))
      .returning();

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_UPDATED_ANNOUNCEMENT',
      entityType: 'announcement',
      entityId: id,
      metadata: body,
      req,
    });

    res.json({ announcement: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/announcements/:id', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const [deleted] = await db
      .delete(announcements)
      .where(eq(announcements.id, id))
      .returning({ id: announcements.id, title: announcements.title });

    if (!deleted) {
      return res.status(404).json({ error: 'Announcement not found.' });
    }

    await logAudit({
      actorId: req.user.id,
      actorRole: 'admin',
      action: 'ADMIN_DELETED_ANNOUNCEMENT',
      entityType: 'announcement',
      entityId: id,
      req,
    });

    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

export default router;
