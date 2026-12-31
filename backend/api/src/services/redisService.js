/**
 * @fileoverview Redis client and cryptographic Stable-QR / Rotating-Challenge state manager.
 *
 * How Stable-QR + Rotating-Key works:
 * - The QR code displayed on the teacher's projector encodes ONLY an immutable session pointer:
 *   `pwatt://session/<sessionPublicCode>`. Therefore, the QR image pixels never flicker or change.
 * - Simultaneously, on Redis, the server rotates an unpredictable 256-bit epoch key every
 *   `keyRotationSeconds` (default 10s).
 * - When a student scans the static QR on the mobile app, the app requests a live challenge
 *   from `/api/v1/sessions/:code/challenge`. The backend reads the current active epoch key,
 *   mints a single-use `challengeId` + `nonce` + randomized active `livenessChallenge`, signs
 *   it with HMAC-SHA256, and stores it in Redis with a strict TTL (`CHALLENGE_TTL_SECONDS`).
 * - When the student submits attendance, Redis `GETDEL` atomically consumes the challenge so
 *   replays are impossible even under concurrent requests.
 */
import crypto from 'node:crypto';
import Redis from 'ioredis';
import { env } from '../config/env.js';
import { signChallengePayload, verifyChallengeSignature } from './cryptoService.js';
import { logger } from '../utils/logger.js';

export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null, // Required by BullMQ
  enableReadyCheck: true,
});

redis.on('error', (err) => {
  logger.error('Redis connection error', { error: err.message });
});

const LIVENESS_PROMPTS = ['blink', 'turn_left', 'turn_right', 'smile'];

// Sub-2-second anti-share QR parameters:
// Visual QR rotates every 1,000 ms; server rejects any QR frame older than 1,800 ms.
export const QR_FRAME_STEP_MS = 1000;
export const QR_FRAME_MAX_AGE_MS = 1800;

function computeQrFrameMac(sessionId, slot) {
  return crypto
    .createHmac('sha256', env.QR_SIGNING_SECRET)
    .update(`qr:${sessionId}:${slot}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * Generates the current 1-second rotating QR payload (`pwatt://q/<code_>.<slot>.<mac>`).
 * Compact (~51 chars) so mobile cameras lock in <150ms while expiring in <=1.8s.
 */
export function generateRotatingQrFrame(sessionId, sessionPublicCode, nowMs = Date.now()) {
  const slot = Math.floor(nowMs / QR_FRAME_STEP_MS);
  const mac = computeQrFrameMac(sessionId, slot);
  const qrToken = `${slot}.${mac}`;
  return {
    slot,
    mac,
    qrToken,
    qrPayload: `pwatt://q/${sessionPublicCode}.${qrToken}`,
  };
}

/**
 * Verifies a scanned rotating QR credential (`<slot>.<mac>`) against:
 * 1. HMAC integrity bound to `sessionId` and `slot`
 * 2. Strict < 1.8 second lifetime from slot start (prevents photo/WhatsApp sharing)
 */
export function verifyRotatingQrToken(sessionId, qrToken, nowMs = Date.now()) {
  if (!qrToken || typeof qrToken !== 'string') {
    return { valid: false, reason: 'missing_qr_token' };
  }
  const parts = qrToken.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'malformed_qr_token' };
  }
  const [slotStr, mac] = parts;
  if (!/^\d+$/.test(slotStr) || !/^[0-9a-f]{16}$/i.test(mac)) {
    return { valid: false, reason: 'malformed_qr_token' };
  }

  const slot = Number(slotStr);
  const expectedMac = computeQrFrameMac(sessionId, slot);
  const a = Buffer.from(mac.toLowerCase(), 'utf8');
  const b = Buffer.from(expectedMac, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'invalid_qr_token_mac' };
  }

  const slotStartMs = slot * QR_FRAME_STEP_MS;
  const ageMs = nowMs - slotStartMs;
  if (ageMs < -1000 || ageMs > QR_FRAME_MAX_AGE_MS) {
    return { valid: false, reason: 'qr_token_expired' };
  }

  return { valid: true, slot, ageMs };
}

/**
 * Returns the active rotating cryptographic key for an attendance session.
 * Automatically rotates whenever the current epoch window elapses.
 *
 * @param {string} sessionId
 * @param {number} rotationSeconds
 * @returns {Promise<{ epoch: number, secretKey: string, nextRotationAt: string, secondsUntilRotation: number }>}
 */
export async function getOrRotateSessionKey(sessionId, rotationSeconds = env.QR_KEY_ROTATION_SECONDS) {
  const nowSec = Math.floor(Date.now() / 1000);
  const epoch = Math.floor(nowSec / rotationSeconds);
  const epochEndSec = (epoch + 1) * rotationSeconds;
  const secondsUntilRotation = Math.max(1, epochEndSec - nowSec);
  const redisKey = `qr:session:${sessionId}:epoch:${epoch}`;

  let secretKey = await redis.get(redisKey);
  if (!secretKey) {
    const candidate = crypto.randomBytes(32).toString('hex');
    const ttlSec = Math.max(rotationSeconds + 25, env.CHALLENGE_TTL_SECONDS + rotationSeconds + 10);
    // NX ensures concurrent viewers in the same epoch get the exact same rotating key
    await redis.set(redisKey, candidate, 'EX', ttlSec, 'NX');
    secretKey = (await redis.get(redisKey)) || candidate;
  }

  return {
    epoch,
    secretKey,
    nextRotationAt: new Date(epochEndSec * 1000).toISOString(),
    secondsUntilRotation,
  };
}

/**
 * Issues a short-lived, single-use cryptographic challenge bound to:
 * (session, current rotating key epoch, student, registered device).
 */
export async function issueAttendanceChallenge({
  sessionId,
  studentId,
  deviceId,
  rotationSeconds,
  gpsVerified = false,
  gpsDistanceMeters = null,
  ultrasonicVerified = false,
  ultrasonicConfidence = null,
}) {
  const activeKey = await getOrRotateSessionKey(sessionId, rotationSeconds);
  const challengeId = crypto.randomUUID();
  const nonce = crypto.randomBytes(24).toString('base64url');
  const livenessChallenge = LIVENESS_PROMPTS[crypto.randomInt(0, LIVENESS_PROMPTS.length)];
  const issuedAt = Date.now();
  const expiresAt = issuedAt + env.CHALLENGE_TTL_SECONDS * 1000;

  // Derive a per-challenge key commitment from the rotating epoch key without leaking the key itself
  const keyCommitment = crypto
    .createHmac('sha256', activeKey.secretKey)
    .update(`${challengeId}:${studentId}:${deviceId}:${nonce}`)
    .digest('hex');

  const payload = {
    challengeId,
    sessionId,
    studentId,
    deviceId,
    keyEpoch: activeKey.epoch,
    keyCommitment,
    nonce,
    livenessChallenge,
    gpsVerified: Boolean(gpsVerified),
    gpsDistanceMeters,
    ultrasonicVerified: Boolean(ultrasonicVerified),
    ultrasonicConfidence,
    issuedAt,
    expiresAt,
  };

  const serverSignature = signChallengePayload(payload);
  const storedRecord = JSON.stringify({ ...payload, serverSignature });

  await redis.set(`qr:challenge:${challengeId}`, storedRecord, 'EX', env.CHALLENGE_TTL_SECONDS);

  return {
    ...payload,
    serverSignature,
  };
}

/**
 * Atomically consumes and verifies a single-use attendance challenge from Redis.
 * Prevents replay attacks, cross-student sharing, and expired challenge submissions.
 *
 * @returns {Promise<{ valid: boolean, reason?: string, challenge?: object }>}
 */
export async function consumeAndVerifyChallenge({
  challengeId,
  sessionId,
  studentId,
  deviceId,
  nonce,
  serverSignature,
}) {
  if (!challengeId || !nonce || !serverSignature) {
    return { valid: false, reason: 'missing_challenge_fields' };
  }

  const raw = await redis.getdel(`qr:challenge:${challengeId}`);
  if (!raw) {
    return { valid: false, reason: 'challenge_expired_or_replayed' };
  }

  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    return { valid: false, reason: 'corrupt_challenge_record' };
  }

  if (Date.now() > record.expiresAt) {
    return { valid: false, reason: 'challenge_expired' };
  }

  if (
    record.sessionId !== sessionId ||
    record.studentId !== studentId ||
    record.deviceId !== deviceId ||
    record.nonce !== nonce
  ) {
    return { valid: false, reason: 'challenge_binding_mismatch' };
  }

  const { serverSignature: storedSig, ...payloadWithoutSig } = record;
  if (storedSig !== serverSignature || !verifyChallengeSignature(payloadWithoutSig, serverSignature)) {
    return { valid: false, reason: 'invalid_server_challenge_signature' };
  }

  // Verify the Redis 10s rotating epoch key commitment
  if (record.keyEpoch !== undefined && record.keyCommitment) {
    const epochSecret = await redis.get(`qr:session:${record.sessionId}:epoch:${record.keyEpoch}`);
    if (!epochSecret) {
      return { valid: false, reason: 'session_key_epoch_expired' };
    }
    const expectedCommit = crypto
      .createHmac('sha256', epochSecret)
      .update(`${record.challengeId}:${record.studentId}:${record.deviceId}:${record.nonce}`)
      .digest('hex');
    const commitBuf = Buffer.from(String(record.keyCommitment), 'utf8');
    const expCommitBuf = Buffer.from(expectedCommit, 'utf8');
    if (
      commitBuf.length !== expCommitBuf.length ||
      !crypto.timingSafeEqual(commitBuf, expCommitBuf)
    ) {
      return { valid: false, reason: 'invalid_epoch_key_commitment' };
    }
  }

  return { valid: true, challenge: record };
}

/**
 * Prevents replay of exact captured frame bytes across attempts, sessions, or accounts.
 * @param {string} framesHash
 * @param {string} studentId
 * @returns {Promise<boolean>} true if fresh (not seen before), false if replayed
 */
export async function claimFreshFrameHash(framesHash, studentId) {
  const res = await redis.set(
    `attendance:framehash:${framesHash}`,
    `${studentId}:${Date.now()}`,
    'EX',
    24 * 3600,
    'NX'
  );
  return res === 'OK';
}

const MAX_FAILED_ATTEMPTS_PER_SESSION = 4;

/**
 * Checks if a student has exceeded failed verification attempts in a session.
 */
export async function isSessionAttemptLocked(sessionId, studentId) {
  const count = Number((await redis.get(`attendance:fail:${sessionId}:${studentId}`)) || 0);
  return count >= MAX_FAILED_ATTEMPTS_PER_SESSION;
}

/**
 * Increments failed verification attempts for a (session, student) pair.
 */
export async function recordFailedVerificationAttempt(sessionId, studentId) {
  const key = `attendance:fail:${sessionId}:${studentId}`;
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, 3600);
  }
  return count;
}

/**
 * Stores a short-lived single-use mobile OAuth exchange code bound to a PKCE S256 challenge.
 */
export async function storeMobileAuthCode({
  code,
  token,
  user,
  requiresRegistration,
  codeChallenge,
}) {
  const payload = JSON.stringify({
    token,
    user,
    requiresRegistration: Boolean(requiresRegistration),
    codeChallenge,
  });
  await redis.set(`oauth:mobile_code:${code}`, payload, 'EX', 120);
}

/**
 * Atomically consumes a single-use mobile OAuth exchange code from Redis.
 */
export async function consumeMobileAuthCode(code) {
  if (!code || typeof code !== 'string') return null;
  const raw = await redis.getdel(`oauth:mobile_code:${code}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
