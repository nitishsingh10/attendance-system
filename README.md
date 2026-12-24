# Secure Dynamic Attendance System

A production-oriented, multi-layer attendance platform engineered to prevent proxy attendance, identity impersonation, QR-code sharing, and presentation attacks.

---

## Project Structure

```text
attendance-system/
├── backend/
│   ├── api/                 # Main Node.js + Express 5 (Plain JS) + Drizzle ORM + BullMQ API
│   └── ml-service/          # Isolated Python FastAPI ML & Computer Vision Service (+ data/)
├── frontend/
│   ├── web/                 # Next.js Web Dashboard (Admin, Teacher, Read-Only Student Portal)
│   └── mobile/              # React Native (Expo) Student Mobile App (Attendance Marking)
├── docs/
│   ├── ARCHITECTURE.md      # Deep dive into Stable-QR, crypto keys, & verification pipeline
│   ├── API_REFERENCE.md     # Complete REST & SSE endpoint documentation
│   └── SECURITY_AND_PRIVACY.md # Encryption, consent, retention & RBAC guarantees
└── docker-compose.yml       # Full multi-container orchestration
```

---

## Key Features Implemented

1. **Strict Google OAuth Domain & Role Governance**
   - **Admin (`connect@nitishsingh.in`)**: Exclusive administrator dashboard to onboard teachers, manage batches, add/change subjects across batches, curate classroom environment reference datasets, review device replacement requests, and inspect audit logs.
   - **Teachers (`@pw.live`)**: Must be pre-registered by the Administrator. Supports live **Google Calendar API sync**, mapping calendar events to subjects/batches/classrooms, launching minimal Live QR attendance sessions, reviewing flagged submissions, and manual alternative verification.
   - **Students (`@pwioi.com`)**: Self-register and verify their own profile details (`fullName`, `rollNumber`, `batchId`, `phone`, biometric consent) after Google sign-in.
   - **Zero Mock Data**: Every view, table, chart, and ML score comes strictly from real database, Redis, Google Calendar, and computer vision computations.

2. **Stable-QR + Rotating Cryptographic Key Protocol**
   - The projected Teacher QR display shows **only minimal class info, the active countdown timer, and the QR code**.
   - The QR encodes an immutable session pointer (`pwatt://session/<sessionPublicCode>`) so **the QR matrix image never flickers or changes**.
   - Behind the scenes, Redis rotates the session's cryptographic challenge key every `QR_KEY_ROTATION_SECONDS` (default 10s). When scanned, the mobile app requests a short-lived, single-use, HMAC-signed challenge bound to the current rotating key epoch, the student, their registered device, and a randomized active liveness prompt.

3. **Mobile-Only Attendance Marking & Hardware-Backed Device Binding**
   - Students check their **Course Breakdown** on the Next.js Web Dashboard (read-only).
   - Attendance submission is strictly restricted to the **React Native Mobile App** (`X-Client-Platform: mobile-app` + Ed25519 signature generated from the private key stored in `expo-secure-store`).
   - Database-level `UNIQUE(session_id, student_id)` enforces one attendance record per student per session.

4. **Isolated Python FastAPI ML Service (`backend/ml-service`)**
   - Protected by HMAC internal service authentication (`X-ML-Timestamp`, `X-ML-Signature`).
   - **Facial Identity**: OpenCV YuNet + SFace ONNX aligned facial embeddings (encrypted at rest in PostgreSQL with AES-256-GCM; raw enrollment photos discarded).
   - **Liveness & Anti-Spoofing**: Passive sharpness, 2D FFT Moiré screen-grid detection, glare/chrominance checks, plus temporal multi-frame motion and active challenge cues.
   - **Classroom Environment Verification**: Masks out the student's face bounding box and compares background scene descriptors against curated multi-angle classroom reference datasets stored under `backend/ml-service/data/classrooms/`.

---

## Local Development Setup

### Prerequisites
- Node.js `>= 22`
- Python `3.11`
- PostgreSQL `17` & Redis `7`
- Google Cloud OAuth 2.0 Client ID & Secret (with Google Calendar API enabled)

### 1. Configure Google OAuth
Create an OAuth 2.0 Web Client (and optional iOS/Android client IDs) in Google Cloud Console:
- Enable **Google Calendar API**
- Authorized redirect URI: `http://localhost:3000/auth/callback`
- Update `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `backend/api/.env`, `frontend/web/.env.local`, and `frontend/mobile/.env`.

### 2. Start Python ML Service
```bash
cd backend/ml-service
source .venv/bin/activate
python scripts/download_models.py   # Downloads YuNet + SFace ONNX weights into data/models/
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 3. Start Main Node.js Express 5 API
```bash
cd backend/api
npx drizzle-kit push
npm run dev
```

### 4. Start Next.js Web Dashboard
```bash
cd frontend/web
npm run dev
```
Open `http://localhost:3000`. Sign in as `connect@nitishsingh.in` first to create batches, subjects, classrooms, and add `@pw.live` teachers.

### 5. Start React Native Student Mobile App
```bash
cd frontend/mobile
npx expo start
```

---

## Running Tests
```bash
# Backend Node.js crypto & policy unit tests
cd backend/api && npm test

# Python ML pipeline pytest suite
cd backend/ml-service && source .venv/bin/activate && python -m pytest -v

# Next.js production build check
cd frontend/web && npm run build

# React Native TypeScript check
cd frontend/mobile && npx tsc --noEmit
```
