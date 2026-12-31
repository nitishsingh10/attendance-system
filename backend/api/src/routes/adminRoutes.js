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
import { eq, desc, asc, sql } from 'drizzle-orm';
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

export default router;
