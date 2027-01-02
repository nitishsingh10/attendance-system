# System Architecture

## 1. High-Level Service Topology

```
┌───────────────────────────┐       ┌───────────────────────────┐
│  React Native Mobile App  │       │   Next.js Web Dashboard   │
│ (QR + GPS + 18.2–19.6kHz  │       │ (Admin / Teacher + Web    │
│  Audio + Camera + Ed25519)│       │  Audio Ultrasonic Beacon) │
└─────────────┬─────────────┘       └─────────────┬─────────────┘
              │ HTTPS + JWT + Ed25519 Sig         │ HTTPS + JWT + SSE
              └─────────────────┬─────────────────┘
                                ▼
              ┌───────────────────────────────────┐
              │   Node.js + Express 5 Main API    │
              │  - Google OAuth & Calendar Sync   │
              │  - Drizzle ORM + PostgreSQL       │
              │  - Redis Sub-2s QR & Challenge    │
              │  - Haversine Geofence & Ultrasonic│
              │  - Human-in-the-Loop RL Feedback  │
              │  - BullMQ Privacy Retention       │
              └─────────────────┬─────────────────┘
                                │ Internal HMAC-Signed HTTP
                                ▼
              ┌───────────────────────────────────┐
              │  Python + FastAPI ML Service      │
              │  - YuNet + SFace Face Embeddings  │
              │  - Passive + Active Liveness PAD  │
              │  - Classroom Env Scene Matching   │
              └───────────────────────────────────┘
```

## 2. Anti-Share & Anti-Video-Call-Proxy Protocol

1. **Strict Rotating Version 5 QR (`redisService.js`, `LiveQrProjector.tsx`) — Default ON (Admin Toggle `rotatingQrRequired`)**:
   - Teacher starts a session (`POST /api/v1/sessions`).
   - When `rotatingQrRequired = true` (default): every `1,000 ms`, SSE (`/api/v1/sessions/:code/qr-stream`) pushes `pwatt://q/<sessionPublicCode>.<slot>.<mac>` with `1,800 ms` server TTL (`QR_FRAME_MAX_AGE_MS`). `LiveQrProjector.tsx` renders **Version 5 (`37×37`, `maskPattern: 0`)** so ~91.5% of cubes stay stationary and only the ~8.5% flipped cubes gently cross-fade over `140 ms`.
   - When `rotatingQrRequired = false`: renders a static `pwatt://session/<sessionPublicCode>` QR.
2. **Near-Ultrasonic Acoustic Challenge (18.2–19.6 kHz, `ultrasonicService.js`)**:
   - Simultaneously while active, the teacher projector plays a rotating 8-tone FSK beacon (`[18200..19600]` Hz, `90 ms` dual-tone preamble + `6` HMAC data octal symbols + `2` CRC6 symbols, rotating every `3,000 ms`).
   - VoIP / video-call codecs (WhatsApp, Zoom, Google Meet) strip frequencies above ~8–16 kHz, preventing remote attendees from receiving the acoustic token.
   - The Student Mobile App continuously captures uncompressed 44.1/48 kHz mono PCM via the local `UltrasonicAudio` native module and runs a Hann-windowed Goertzel decoder (`ultrasonicDecoder.ts`).
3. **Mandatory Campus/Classroom GPS Geofence + Mock-Location Guard (`geofenceService.js`)**:
   - Every `/sessions/:code/challenge` and `/student/attendance/submit` request requires a fresh (`<=25s`), accurate (`<=200m`), non-mocked (`isMocked !== true`) GPS fix via `expo-location`.
   - Distance is checked via Haversine against the Classroom coordinates first (when set) or global Campus Geofence (`system_settings`), failing closed (`GEOFENCE_NOT_CONFIGURED`) if enabled without coordinates.
   - Coordinates (`lat:lng`) are cryptographically signed inside the student's Ed25519 `deviceSignature`.
4. **Single-Use Challenge & Atomic Replay Protection**:
   - Passing QR + GPS + Ultrasonic checks mints a single-use `challengeId` stored in Redis with a 30s TTL and consumed atomically via `GETDEL` upon photo/biometric submission (`POST /api/v1/student/attendance/submit`).

## 3. Runtime Verification Modes & RL Self-Training

Controlled dynamically in Admin (`/admin` -> **ML & RL Training**):
- **Photo Gallery Mode (`mlVerificationEnabled = false`, default for testing)**: Students skip facial enrollment; live QR + GPS + Ultrasonic + classroom selfie proof is marked `approved` and stored encrypted (72h TTL) so faculty can visually inspect all student photos and mark suspicious entries Absent.
- **Live ML Verification (`mlVerificationEnabled = true`)**: Enforces `yunet+sface-onnx` enrollment and evaluates face identity, active/passive liveness, and classroom environment independently.
- **RL Self-Training (`mlSelfTrainingEnabled = true`)**: Logs faculty Present/Absent decisions as RL rewards in `ml_feedback_events`, updates enrolled facial vectors via Day-1-baseline-anchored EMA (`alpha = 0.12`), expands classroom environment references, and calibrates thresholds.

## 4. Independent Multi-Signal Verification

| Signal | Source | Stored Fields |
|---|---|---|
| Rotating QR Challenge | Redis `GETDEL` + <1.8s HMAC | `qrValid`, `challengeId`, `challengeKeyEpoch` |
| Campus/Room Geofence | `expo-location` + Haversine + `isMocked` block | `gpsVerified`, `gpsDistanceMeters` |
| Room Acoustic Beacon | 18.2–19.6 kHz FSK + CRC6 + HMAC | `ultrasonicVerified`, `ultrasonicConfidence` |
| Device Auth | SecureStore Ed25519 signature (incl. GPS & framesHash) | `deviceSignatureValid`, `deviceId` |
| Facial Identity | YuNet + SFace cosine similarity | `faceMatched`, `faceConfidence` |
| Classroom Context | Face-masked spatial color+edge descriptor | `environmentMatched`, `environmentConfidence` |
| Liveness / PAD | Sharpness, FFT Moiré, glare, temporal flow | `livenessPassed`, `livenessScore`, `livenessChallengeType` |

## 5. Admin Operations: Scheduling, Directory & Broadcasts

- **`scheduled_classes` table**: Stores Admin-created or repeating weekly class timetables bound to `batch_subjects` and optional `classrooms`. Editing start/end times automatically sets `status = 'rescheduled'`, while cancellations preserve the slot visibly as `'cancelled'` in Teacher Web (`/teacher`), Student Web (`/student`), and Mobile Timetable (`schedule.tsx`).
- **`announcements` table**: Supports `normal`, `important`, and `urgent` priority banners targeted at `all`, `students`, or `teachers` (optionally scoped to a specific `target_batch_id`), with pinning, archiving, and optional expiry timestamps.
- **Student Directory Control**: Enables Admin to inspect biometric/device readiness, transfer batches, toggle `alternativeVerificationMode`, or suspend student accounts cleanly.
