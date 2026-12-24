# System Architecture

## 1. High-Level Service Topology

```
┌───────────────────────────┐       ┌───────────────────────────┐
│  React Native Mobile App  │       │   Next.js Web Dashboard   │
│  (Student Attendance)     │       │ (Admin / Teacher / View)  │
└─────────────┬─────────────┘       └─────────────┬─────────────┘
              │ HTTPS + JWT + Ed25519 Sig         │ HTTPS + JWT + SSE
              └─────────────────┬─────────────────┘
                                ▼
              ┌───────────────────────────────────┐
              │   Node.js + Express 5 Main API    │
              │  - Google OAuth & Calendar Sync   │
              │  - Drizzle ORM + PostgreSQL       │
              │  - Redis Rotating QR Keys         │
              │  - BullMQ Privacy Retention       │
              │  - Risk & Policy Decision Engine  │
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

## 2. Stable-QR / Rotating-Challenge Protocol

Standard animated QR codes rapidly shift visual modules, causing camera autofocus lag in crowded lecture halls. To keep the projected QR image completely steady while retaining cryptographic key rotation:

1. Teacher starts a session (`POST /api/v1/sessions`). The backend creates an immutable `sessionPublicCode` (e.g. `SESS-A1B2C3D4E5F6`) and sets an expiration timer (`expiresAt`).
2. The projected QR encodes `pwatt://session/<sessionPublicCode>`. **The QR image pixels never change.**
3. In Redis, `getOrRotateSessionKey(sessionId, rotationSeconds)` derives a fresh 256-bit key every `keyRotationSeconds` (default `10s`).
4. When a student scans the QR code on the mobile app, the app calls `POST /api/v1/sessions/:code/challenge`.
5. The server checks batch enrollment, device authorization, and absence of prior submission, then mints a single-use challenge containing:
   - `challengeId`, `nonce`, `keyEpoch`, `keyCommitment = HMAC(activeRotatingKey, ...)`
   - `livenessChallenge` (`blink` | `turn_left` | `turn_right` | `smile`)
   - `serverSignature = HMAC(QR_SIGNING_SECRET, payload)`
6. The challenge is stored in Redis with a 30-second TTL and atomically consumed via `GETDEL` on submission (`POST /api/v1/student/attendance/submit`), preventing replay or cross-student sharing.

## 3. Independent Multi-Signal Verification

Per Specification Sections 4.3, 5, and 6, the backend keeps every signal separate:

| Signal | Source | Stored Fields |
|---|---|---|
| QR Challenge | Redis `GETDEL` + HMAC | `qrValid`, `challengeId`, `challengeKeyEpoch` |
| Device Auth | SecureStore Ed25519 signature | `deviceSignatureValid`, `deviceId` |
| Facial Identity | YuNet + SFace cosine similarity | `faceMatched`, `faceConfidence` |
| Classroom Context | Face-masked spatial color+edge descriptor | `environmentMatched`, `environmentConfidence` |
| Liveness / PAD | Sharpness, FFT Moiré, glare, temporal flow | `livenessPassed`, `livenessScore`, `livenessChallengeType` |

Borderline confidence or environment mismatch never auto-rejects a genuine student; instead, `riskPolicyService.js` flags the record for the **Faculty Review Queue**.
