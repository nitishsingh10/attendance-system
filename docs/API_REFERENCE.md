# API Reference

Base URL: `http://localhost:4000/api/v1`

## Authentication (`/auth`)
- `GET /auth/config` — Public OAuth configuration status.
- `POST /auth/google/id-token` — Verify Google ID token (`@pwioi.com`, `@pw.live`, `connect@nitishsingh.in`).
- `GET /auth/google/url?includeCalendar=true` — Build Google OAuth 2.0 URL.
- `POST /auth/google/code` — Exchange OAuth code for JWT + store encrypted Google Calendar tokens.
- `GET /auth/batches` — List active batches for student registration.
- `POST /auth/student/register` — Complete student profile verification & biometric consent.
- `GET /auth/me` — Return current user, role profile, and active registered device.

## Administrator (`/admin`, requires `connect@nitishsingh.in`)
- `GET /admin/overview` — Live database counts.
- `GET /admin/teachers`, `POST /admin/teachers`, `PATCH /admin/teachers/:id` — Manage `@pw.live` faculty allowlist.
- `GET /admin/batches`, `POST /admin/batches`, `PATCH /admin/batches/:id` — Manage batches.
- `GET /admin/subjects`, `POST /admin/subjects`, `PATCH /admin/subjects/:id` — Manage subjects.
- `GET /admin/batch-subjects`, `POST /admin/batch-subjects`, `PATCH /admin/batch-subjects/:id`, `DELETE /admin/batch-subjects/:id` — Assign/change subjects & teachers per batch.
- `GET /admin/classrooms`, `POST /admin/classrooms` — Manage classrooms.
- `POST /admin/classrooms/:id/references`, `DELETE /admin/classrooms/:id/references/:refId` — Enroll/delete classroom environment reference descriptors in ML service.
- `GET /admin/device-requests`, `POST /admin/device-requests/:id/review` — Approve/reject student device replacement requests.
- `GET /admin/audit-logs` — Inspect audit trail.

## Teacher (`/teacher`, requires `@pw.live`)
- `GET /teacher/subjects` — Assigned batch-subjects.
- `GET /teacher/classrooms` — Classrooms & environment ML readiness.
- `GET /teacher/calendar/events`, `POST /teacher/calendar/sync`, `PATCH /teacher/calendar/events/:id/link` — Google Calendar sync & linking.
- `GET /teacher/sessions`, `GET /teacher/sessions/:sessionId/roster`, `POST /teacher/sessions/:sessionId/manual-attendance` — Sessions & manual fallback.
- `GET /teacher/review-queue`, `POST /teacher/attendance/:recordId/review` — Faculty review workflow.

## Sessions & Stable-QR (`/sessions`)
- `POST /sessions` — Start attendance session & prime rotating key in Redis.
- `GET /sessions/:code/qr-state` — Fetch minimal class info, countdown, and key epoch.
- `GET /sessions/:code/qr-stream` — SSE stream for real-time timer & key epoch updates.
- `POST /sessions/:id/end` — Close session early.
- `POST /sessions/:code/challenge` — (Mobile App) Request single-use signed challenge + randomized liveness prompt.

## Student (`/student`, requires `@pwioi.com`)
- `GET /student/dashboard` — Course Breakdown attendance metrics (read-only).
- `GET /student/subjects/:batchSubjectId/history` — Session-by-session subject history.
- `GET /student/schedule` — Synced classes for student's batch.
- `GET /student/device`, `POST /student/device/register`, `POST /student/device/reset-request` — Device key management.
- `POST /student/biometrics/enroll`, `POST /student/biometrics/withdraw` — Encrypted facial template enrollment & consent withdrawal.
- `POST /student/attendance/submit` — (Mobile App only) Verify challenge, Ed25519 device signature, face, liveness, and classroom environment.
