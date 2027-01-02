/**
 * @fileoverview PostgreSQL Drizzle ORM Schema for the Secure Dynamic Attendance System.
 *
 * Key architectural guarantees enforced at the database layer:
 * 1. Role separation (admin, teacher, student) tied to verified Google domains.
 * 2. One attendance submission per student per session via UNIQUE(session_id, student_id).
 * 3. Encrypted storage for biometric facial embeddings and Google Calendar OAuth tokens.
 * 4. Independent storage of verification signals (face, classroom environment, liveness, device, QR).
 * 5. Complete audit log trail for sensitive administrative, biometric, and review actions.
 */
import { sql } from 'drizzle-orm';
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  integer,
  boolean,
  real,
  doublePrecision,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

// --- Enums ---

export const userRoleEnum = pgEnum('user_role', ['admin', 'teacher', 'student']);
export const deviceStatusEnum = pgEnum('device_status', ['active', 'pending_replacement', 'revoked']);
export const resetRequestStatusEnum = pgEnum('reset_request_status', ['pending', 'approved', 'rejected']);
export const sessionStatusEnum = pgEnum('session_status', ['active', 'ended', 'cancelled']);
export const attendanceStatusEnum = pgEnum('attendance_status', ['pending', 'flagged', 'approved', 'rejected']);

// --- 1. Core Users & Role Profiles ---

// Users table stores all users (admins, teachers, students) with role-based separation
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull().unique(),
    // Nullable until an admin-created teacher signs in with Google for the first time
    // what domain the user belongs to is verified via Google OAuth and stored in the `googleSub` field.
    googleSub: text('google_sub').unique(),
    role: userRoleEnum('role').notNull(),
    fullName: text('full_name').notNull(),
    avatarUrl: text('avatar_url'),
    isActive: boolean('is_active').notNull().default(true),
    tokenVersion: integer('token_version').notNull().default(1),
    // Students complete self-registration and verification before accessing attendance flows
    registrationCompleted: boolean('registration_completed').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('users_role_idx').on(table.role)]
);

export const batches = pgTable('batches', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: text('code').notNull().unique(), // e.g., "PWIOI-2025-A"
  name: text('name').notNull(), // e.g., "School of Technology - Batch A"
  program: text('program').notNull(), // e.g., "Computer Science & AI"
  academicYear: text('academic_year').notNull(), // e.g., "2025-2026"
  semester: integer('semester').notNull().default(1),
  isActive: boolean('is_active').notNull().default(true),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const students = pgTable(
  'students',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    rollNumber: text('roll_number').notNull().unique(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => batches.id, { onDelete: 'restrict' }),
    phone: text('phone'),
    // Explicit privacy consent & manual/alternative fallback per Section 10
    biometricConsentGiven: boolean('biometric_consent_given').notNull().default(false),
    biometricConsentAt: timestamp('biometric_consent_at', { withTimezone: true }),
    alternativeVerificationMode: boolean('alternative_verification_mode').notNull().default(false),
    faceEnrolled: boolean('face_enrolled').notNull().default(false),
    faceEnrolledAt: timestamp('face_enrolled_at', { withTimezone: true }),
    calendarConnected: boolean('calendar_connected').notNull().default(false),
    lastCalendarSyncAt: timestamp('last_calendar_sync_at', { withTimezone: true }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('students_batch_idx').on(table.batchId)]
);

export const teachers = pgTable('teachers', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }), 
  employeeId: text('employee_id').notNull().unique(),
  department: text('department').notNull(),
  designation: text('designation'),
  phone: text('phone'),
  calendarConnected: boolean('calendar_connected').notNull().default(false),
  lastCalendarSyncAt: timestamp('last_calendar_sync_at', { withTimezone: true }),
  addedByAdminId: uuid('added_by_admin_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Encrypted Google OAuth tokens for teacher Google Calendar API synchronization
// Stored separately from the main users table to minimize exposure of sensitive tokens
// oauthTokens table is only accessible by the backend service with strict access controls
// how do we verify that the tokens are valid? We can use the Google OAuth tokeninfo endpoint to validate the access token and refresh token periodically. If the access token is expired, we can use the refresh token to obtain a new access token. If the refresh token is invalid or revoked, we can prompt the teacher to re-authenticate with Google.
// The encrypted tokens are stored using AES-256-GCM with a unique IV and authentication tag for each token. The encryption key is stored in a secure environment variable and rotated periodically.
// AES-256-GCM is decrytable only with the correct key, IV, and authentication tag. The encrypted tokens are never stored in plaintext in the database or logs.
export const oauthTokens = pgTable('oauth_tokens', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull().default('google'),
  encryptedAccessToken: text('encrypted_access_token').notNull(),
  accessTokenIv: text('access_token_iv').notNull(),
  accessTokenTag: text('access_token_tag').notNull(),
  encryptedRefreshToken: text('encrypted_refresh_token'),
  refreshTokenIv: text('refresh_token_iv'),
  refreshTokenTag: text('refresh_token_tag'),
  scope: text('scope'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- 2. Curriculum: Subjects & Batch Assignments ---

export const subjects = pgTable('subjects', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: text('code').notNull().unique(), // e.g., "301ADS"
  name: text('name').notNull(), // e.g., "Advance Data Structures and Algorithms"
  description: text('description'),
  credits: integer('credits').notNull().default(4),
  minAttendancePercent: integer('min_attendance_percent').notNull().default(75),
  isActive: boolean('is_active').notNull().default(true),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Admin assigns/updates subjects across different batches and binds a teacher
export const batchSubjects = pgTable(
  'batch_subjects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => batches.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    teacherId: uuid('teacher_id').references(() => users.id, { onDelete: 'set null' }),
    academicTerm: text('academic_term'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('batch_subjects_unique_idx').on(table.batchId, table.subjectId),
    index('batch_subjects_teacher_idx').on(table.teacherId),
  ]
);

// --- 3. Classrooms & Reference Datasets ---

export const classrooms = pgTable('classrooms', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: text('code').notNull().unique(), // e.g., "LH-101"
  name: text('name').notNull(),
  building: text('building'),
  floor: text('floor'),
  capacity: integer('capacity'),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  geofenceRadiusMeters: integer('geofence_radius_meters').notNull().default(150),
  referencePhotoCount: integer('reference_photo_count').notNull().default(0),
  mlProfileReady: boolean('ml_profile_ready').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const classroomReferences = pgTable(
  'classroom_references',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    classroomId: uuid('classroom_id')
      .notNull()
      .references(() => classrooms.id, { onDelete: 'cascade' }),
    mlReferenceId: text('ml_reference_id').notNull(),
    angleLabel: text('angle_label').notNull(),
    lightingCondition: text('lighting_condition').default('normal'),
    uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('classroom_refs_classroom_idx').on(table.classroomId)]
);

// --- 4. Teacher Google Calendar Events ---

export const calendarEvents = pgTable(
  'calendar_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    teacherId: uuid('teacher_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    googleEventId: text('google_event_id').notNull(),
    summary: text('summary').notNull(),
    description: text('description'),
    location: text('location'),
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    endTime: timestamp('end_time', { withTimezone: true }).notNull(),
    batchSubjectId: uuid('batch_subject_id').references(() => batchSubjects.id, { onDelete: 'set null' }),
    classroomId: uuid('classroom_id').references(() => classrooms.id, { onDelete: 'set null' }),
    syncedAt: timestamp('synced_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('calendar_events_teacher_google_idx').on(table.teacherId, table.googleEventId),
    index('calendar_events_start_idx').on(table.startTime),
  ]
);

// --- 4b. Student Personal Google Calendar Events (Full Timetable) ---

export const studentCalendarEvents = pgTable(
  'student_calendar_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    googleEventId: text('google_event_id').notNull(),
    summary: text('summary').notNull(),
    description: text('description'),
    location: text('location'),
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    endTime: timestamp('end_time', { withTimezone: true }).notNull(),
    isAllDay: boolean('is_all_day').notNull().default(false),
    htmlLink: text('html_link'),
    syncedAt: timestamp('synced_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('student_calendar_events_uidx').on(table.studentId, table.googleEventId),
    index('student_calendar_events_start_idx').on(table.startTime),
  ]
);

// --- 5. Cryptographic Device Registration & Replacement ---

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceFingerprint: text('device_fingerprint').notNull(),
    deviceName: text('device_name').notNull(),
    platform: text('platform').notNull(), // 'ios' | 'android'
    osVersion: text('os_version'),
    publicKeyPem: text('public_key_pem').notNull(),
    keyAlgorithm: text('key_algorithm').notNull().default('ed25519'), // 'ed25519' | 'ecdsa-p256'
    attestationStatus: text('attestation_status').notNull().default('unverified'),
    status: deviceStatusEnum('status').notNull().default('active'),
    registeredAt: timestamp('registered_at', { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
  },
  (table) => [
    index('devices_student_status_idx').on(table.studentId, table.status),
    uniqueIndex('devices_one_active_per_student_uidx')
      .on(table.studentId)
      .where(sql`${table.status} = 'active'`),
    uniqueIndex('devices_active_key')
      .on(table.publicKeyPem)
      .where(sql`${table.status} = 'active'`),
    uniqueIndex('devices_active_fp')
      .on(table.deviceFingerprint)
      .where(sql`${table.status} = 'active'`),
  ]
);

export const deviceResetRequests = pgTable(
  'device_reset_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    oldDeviceId: uuid('old_device_id').references(() => devices.id, { onDelete: 'set null' }),
    reason: text('reason').notNull(),
    status: resetRequestStatusEnum('status').notNull().default('pending'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewNotes: text('review_notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  },
  (table) => [index('device_reset_status_idx').on(table.status)]
);

// --- 6. Encrypted Biometric Templates (Isolated from Ordinary Student APIs) ---

export const biometricTemplates = pgTable('biometric_templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  studentId: uuid('student_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  encryptedEmbedding: text('encrypted_embedding').notNull(),
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  // Baseline Day-1 embedding encrypted separately to prevent EMA poisoning over time
  encryptedBaselineEmbedding: text('encrypted_baseline_embedding'),
  baselineIv: text('baseline_iv'),
  baselineAuthTag: text('baseline_auth_tag'),
  samplesCount: integer('samples_count').notNull().default(1),
  keyVersion: text('key_version').notNull().default('v1'),
  modelName: text('model_name').notNull(),
  embeddingDim: integer('embedding_dim').notNull(),
  qualityScore: real('quality_score'),
  retentionExpiresAt: timestamp('retention_expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- 7. Attendance Sessions & Submissions ---

export const attendanceSessions = pgTable(
  'attendance_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // Immutable public code encoded in the QR image so the QR visual matrix never shifts
    // while the cryptographic challenge key rotates on the server every N seconds.
    sessionPublicCode: text('session_public_code').notNull().unique(),
    batchSubjectId: uuid('batch_subject_id')
      .notNull()
      .references(() => batchSubjects.id, { onDelete: 'restrict' }),
    teacherId: uuid('teacher_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    classroomId: uuid('classroom_id').references(() => classrooms.id, { onDelete: 'set null' }),
    calendarEventId: uuid('calendar_event_id').references(() => calendarEvents.id, { onDelete: 'set null' }),
    durationSeconds: integer('duration_seconds').notNull(),
    keyRotationSeconds: integer('key_rotation_seconds').notNull().default(10),
    status: sessionStatusEnum('status').notNull().default('active'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    index('sessions_teacher_status_idx').on(table.teacherId, table.status),
    index('sessions_batch_subject_idx').on(table.batchSubjectId),
  ]
);

// what is the difference between attendanceSessions and attendanceRecords? attendanceSessions are created by teachers for a specific batch and subject, 
// and they represent a time window during which students can submit their attendance. attendanceRecords are created when students submit their attendance 
// for a specific session, and they contain the verification signals and review metadata for that submission.
export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => attendanceSessions.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
    challengeId: text('challenge_id'),
    challengeKeyEpoch: integer('challenge_key_epoch'),
    status: attendanceStatusEnum('status').notNull().default('pending'),
    submissionMethod: text('submission_method').notNull().default('mobile_biometric'),

    // Independent verification signals (never collapsed into a single opaque number)
    qrValid: boolean('qr_valid').notNull().default(false),
    deviceSignatureValid: boolean('device_signature_valid').notNull().default(false),
    gpsVerified: boolean('gps_verified').notNull().default(false),
    gpsDistanceMeters: real('gps_distance_meters'),
    ultrasonicVerified: boolean('ultrasonic_verified').notNull().default(false),
    ultrasonicConfidence: real('ultrasonic_confidence'),
    faceMatched: boolean('face_matched'),
    faceConfidence: real('face_confidence'),
    environmentMatched: boolean('environment_matched'),
    environmentConfidence: real('environment_confidence'),
    livenessPassed: boolean('liveness_passed'),
    livenessScore: real('liveness_score'),
    livenessChallengeType: text('liveness_challenge_type'),

    // Risk & Faculty Review metadata
    riskLevel: text('risk_level').notNull().default('low'),
    riskFlags: jsonb('risk_flags').notNull().default([]),
    evidenceReferenceId: text('evidence_reference_id'),
    evidenceExpiresAt: timestamp('evidence_expires_at', { withTimezone: true }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewNotes: text('review_notes'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  },
  (table) => [
    // Hard database guarantee: one attendance record per student per session
    uniqueIndex('attendance_one_per_student_session_idx').on(table.sessionId, table.studentId),
    index('attendance_student_idx').on(table.studentId),
    index('attendance_status_idx').on(table.status),
  ]
);

// --- 7b. Temporary Encrypted Verification Evidence (Auto-Purged by Retention Worker) ---

export const attendanceEvidence = pgTable(
  'attendance_evidence',
  {
    recordId: uuid('record_id')
      .primaryKey()
      .references(() => attendanceRecords.id, { onDelete: 'cascade' }),
    encryptedImage: text('encrypted_image').notNull(),
    iv: text('iv').notNull(),
    authTag: text('auth_tag').notNull(),
    mimeType: text('mime_type').notNull().default('image/jpeg'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('attendance_evidence_expires_idx').on(table.expiresAt)]
);

// --- 8. Security & Compliance Audit Logs ---

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    metadata: jsonb('metadata').notNull().default({}),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('audit_logs_actor_idx').on(table.actorId),
    index('audit_logs_created_idx').on(table.createdAt),
  ]
);

// --- 9. Runtime System Settings & RL Human-in-the-Loop Feedback ---

export const systemSettings = pgTable('system_settings', {
  id: text('id').primaryKey().default('global'),
  mlVerificationEnabled: boolean('ml_verification_enabled').notNull().default(false),
  mlSelfTrainingEnabled: boolean('ml_self_training_enabled').notNull().default(false),
  rotatingQrRequired: boolean('rotating_qr_required').notNull().default(true),
  geofenceRequired: boolean('geofence_required').notNull().default(true),
  ultrasonicRequired: boolean('ultrasonic_required').notNull().default(true),
  campusLatitude: doublePrecision('campus_latitude'),
  campusLongitude: doublePrecision('campus_longitude'),
  campusRadiusMeters: integer('campus_radius_meters').notNull().default(400),
  faceStrongThreshold: real('face_strong_threshold').notNull().default(0.44),
  faceBorderlineThreshold: real('face_borderline_threshold').notNull().default(0.34),
  faceHardMismatchThreshold: real('face_hard_mismatch_threshold').notNull().default(0.20),
  envContextThreshold: real('env_context_threshold').notNull().default(0.52),
  livenessPassThreshold: real('liveness_pass_threshold').notNull().default(0.60),
  lastCalibratedAt: timestamp('last_calibrated_at', { withTimezone: true }),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const mlFeedbackEvents = pgTable(
  'ml_feedback_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    recordId: uuid('record_id')
      .notNull()
      .references(() => attendanceRecords.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => attendanceSessions.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    classroomId: uuid('classroom_id').references(() => classrooms.id, { onDelete: 'set null' }),
    initialStatus: attendanceStatusEnum('initial_status').notNull(),
    facultyDecision: attendanceStatusEnum('faculty_decision').notNull(),
    reward: real('reward').notNull(),
    faceConfidence: real('face_confidence'),
    environmentConfidence: real('environment_confidence'),
    livenessScore: real('liveness_score'),
    templateUpdated: boolean('template_updated').notNull().default(false),
    classroomUpdated: boolean('classroom_updated').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('ml_feedback_record_uidx').on(table.recordId),
    index('ml_feedback_created_idx').on(table.createdAt),
  ]
);

// --- 10. Admin Class Scheduling & Campus Announcements ---

export const scheduledClasses = pgTable(
  'scheduled_classes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    batchSubjectId: uuid('batch_subject_id')
      .notNull()
      .references(() => batchSubjects.id, { onDelete: 'cascade' }),
    classroomId: uuid('classroom_id').references(() => classrooms.id, { onDelete: 'set null' }),
    title: text('title'),
    notes: text('notes'),
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    endTime: timestamp('end_time', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('scheduled'), // 'scheduled' | 'rescheduled' | 'cancelled'
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('scheduled_classes_bs_start_idx').on(table.batchSubjectId, table.startTime),
    index('scheduled_classes_start_idx').on(table.startTime),
  ]
);

export const announcements = pgTable(
  'announcements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    priority: text('priority').notNull().default('normal'), // 'normal' | 'important' | 'urgent'
    targetAudience: text('target_audience').notNull().default('all'), // 'all' | 'students' | 'teachers'
    targetBatchId: uuid('target_batch_id').references(() => batches.id, { onDelete: 'cascade' }),
    isPinned: boolean('is_pinned').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('announcements_active_created_idx').on(table.isActive, table.createdAt),
  ]
);
