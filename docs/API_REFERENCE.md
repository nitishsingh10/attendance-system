# API Reference

Base URL: `https://api.attendance.nitishsingh.in/api/v1` (Local: `http://localhost:4000/api/v1`)

## Authentication (`/auth`)
- `GET /auth/config` — Public OAuth configuration and runtime flags (`mlVerificationEnabled`, `mlSelfTrainingEnabled`, `rotatingQrRequired`, `geofenceRequired`, `ultrasonicRequired`, `campusConfigured`).
- `POST /auth/google/id-token` — Verify Google ID token (`@pwioi.com`, `@pw.live`, `connect@nitishsingh.in`).
- `GET /auth/google/url?includeCalendar=true` — Build Google OAuth 2.0 URL.
- `POST /auth/google/code` — Exchange OAuth code for web JWT + store encrypted Google Calendar tokens.
- `GET /auth/google/mobile-start`, `GET /auth/google/mobile-callback` — Mobile Google OAuth relay issuing `clientType: 'mobile'` JWT.
- `GET /auth/batches` — List active batches for student registration.
- `POST /auth/student/register` — Complete student profile verification & biometric consent.
- `GET /auth/me` — Return current user, role profile, runtime `settings`, and active registered device.

## Administrator (`/admin`, requires `connect@nitishsingh.in`)
- `GET /admin/overview` — Live database counts (including upcoming scheduled classes & active announcements).
- `GET /admin/schedules`, `POST /admin/schedules`, `PATCH /admin/schedules/:id`, `DELETE /admin/schedules/:id` — Schedule single or repeating weekly classes, reschedule dates/times (`RESCHEDULED` auto-status), reassign rooms/teachers, or cancel classes.
- `GET /admin/announcements`, `POST /admin/announcements`, `PATCH /admin/announcements/:id`, `DELETE /admin/announcements/:id` — Publish, pin, target (`all`, `students`, `teachers`, or specific batch), archive, and expire campus announcements.
- `GET /admin/students`, `PATCH /admin/students/:id` — Searchable student directory, batch transfers, account active/suspended state, and alternative verification fallback control.
- `GET /admin/teachers`, `POST /admin/teachers`, `PATCH /admin/teachers/:id` — Manage faculty allowlist.
- `GET /admin/batches`, `POST /admin/batches`, `PATCH /admin/batches/:id` — Manage batches.
- `GET /admin/subjects`, `POST /admin/subjects`, `PATCH /admin/subjects/:id` — Manage subjects.
- `GET /admin/batch-subjects`, `POST /admin/batch-subjects`, `PATCH /admin/batch-subjects/:id`, `DELETE /admin/batch-subjects/:id` — Assign/change subjects & teachers per batch.
- `GET /admin/classrooms`, `POST /admin/classrooms`, `PATCH /admin/classrooms/:id/geofence` — Manage classrooms and room-level GPS geofences.
- `GET /admin/geocode?q=...` — Resolve campus/place search or Google Maps URL into coordinates for approximate zone setup.
- `POST /admin/classrooms/:id/references`, `DELETE /admin/classrooms/:id/references/:refId` — Enroll/delete classroom environment reference descriptors in ML service.
- `GET /admin/ml-settings`, `PATCH /admin/ml-settings` — Read/update `mlVerificationEnabled`, `mlSelfTrainingEnabled`, `rotatingQrRequired`, `geofenceRequired`, `ultrasonicRequired`, campus GPS coordinates/radius, calibrated thresholds, and RL feedback stats.
- `POST /admin/ml-settings/calibrate`, `POST /admin/ml-settings/reset-thresholds` — Trigger or reset RL threshold calibration.
- `GET /admin/device-requests`, `POST /admin/device-requests/:id/review` — Approve/reject student device replacement requests.
- `GET /admin/audit-logs` — Inspect audit trail.

## Teacher (`/teacher`, requires teacher JWT)
- `GET /teacher/subjects` — Assigned batch-subjects.
- `GET /teacher/classrooms` — Classrooms & environment ML readiness.
- `GET /teacher/schedules` — Upcoming Admin-scheduled and rescheduled classes assigned to this faculty member.
- `GET /teacher/announcements` — Active campus and faculty announcements.
- `GET /teacher/calendar/events`, `POST /teacher/calendar/sync`, `PATCH /teacher/calendar/events/:id/link` — Google Calendar sync & linking.
- `GET /teacher/sessions`, `GET /teacher/sessions/:sessionId/roster`, `GET /teacher/sessions/:sessionId/evidence-gallery`, `POST /teacher/sessions/:sessionId/manual-attendance` — Sessions, photo gallery review, & manual marking (feeds RL when enabled).
- `GET /teacher/review-queue`, `GET /teacher/attendance/:recordId/evidence`, `POST /teacher/attendance/:recordId/review` — Faculty review workflow (feeds RL when enabled).

## Sessions, Rotating QR & Ultrasonic Beacon (`/sessions`)
- `POST /sessions` — Start attendance session, prime Redis key, return initial `qrPayload` + `ultrasonic` beacon payload.
- `GET /sessions/:code/qr-state` — Fetch minimal class info, countdown, live `qrPayload`, and `ultrasonic` beacon digits.
- `GET /sessions/:code/qr-stream` — SSE stream pushing 1-second rotating QR payloads and 3-second ultrasonic packet updates.
- `POST /sessions/:id/end` — Close session early.
- `POST /sessions/:code/challenge` — (Mobile App) Verify <1.8s `qrToken`, mandatory live non-mocked GPS geofence, and 18.2–19.6 kHz `ultrasonicToken`, then issue signed single-use challenge.

## Student (`/student`, requires student JWT)
- `GET /student/dashboard` — Course Breakdown attendance metrics (read-only).
- `GET /student/subjects/:batchSubjectId/history` — Session-by-session subject history.
- `GET /student/schedule`, `POST /student/calendar/sync` — Unified timetable merging Admin-scheduled classes (with `RESCHEDULED`/`CANCELLED` states), faculty Google Calendar classes, and all upcoming events from the student's Google Calendar.
- `GET /student/announcements` — Active campus and batch-specific announcements.
- `GET /student/device`, `POST /student/device/register`, `POST /student/device/reset-request` — Device key management.
- `POST /student/biometrics/enroll`, `POST /student/biometrics/withdraw` — Encrypted `yunet+sface-onnx` facial template enrollment (with Day-1 baseline anchor) & consent withdrawal.
- `POST /student/attendance/submit` — (Mobile App only) Verify single-use challenge, mandatory GPS geofence + mock guard, Ed25519 device signature (binding frames + GPS), and execute either Photo Gallery proof or full ML pipeline.
