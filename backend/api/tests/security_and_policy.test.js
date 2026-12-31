import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  encryptAESGCM,
  decryptAESGCM,
  signChallengePayload,
  verifyChallengeSignature,
  normalizePublicKeyToPem,
  verifyDeviceSignature,
  computeSpkiDerSha256Hex,
  computeFramesHash,
  issueAppToken,
  verifyAppToken,
} from '../src/services/cryptoService.js';
import { isValidMobileReturnUrl } from '../src/routes/authRoutes.js';
import { resolveRoleFromEmail } from '../src/services/googleAuthService.js';
import { evaluateVerificationPolicy } from '../src/services/riskPolicyService.js';
import {
  computeRlReward,
  cosineSimilarityArrays,
  normalizeVector,
} from '../src/services/mlFeedbackService.js';
import {
  evaluateGeofence,
  haversineDistanceMeters,
} from '../src/services/geofenceService.js';
import {
  computeUltrasonicCrc6,
  generateUltrasonicFrame,
  verifyUltrasonicCode,
} from '../src/services/ultrasonicService.js';
import {
  generateRotatingQrFrame,
  verifyRotatingQrToken,
  issueAttendanceChallenge,
  consumeAndVerifyChallenge,
  storeMobileAuthCode,
  consumeMobileAuthCode,
  redis,
} from '../src/services/redisService.js';
import {
  validateUploadedImageBase64,
  createThumbnailBase64,
} from '../src/services/imageValidationService.js';
import { extractAuthToken, SESSION_COOKIE_NAME } from '../src/middleware/auth.js';
import { verifyNativeAppAttestation } from '../src/services/attestationService.js';
import { env, isOriginAllowed } from '../src/config/env.js';
import sharp from 'sharp';

test.after(async () => {
  await redis.quit();
});

test('AES-256-GCM encrypts and decrypts biometric vectors with tag integrity', () => {
  const embedding = JSON.stringify([0.123, -0.456, 0.789]);
  const enc = encryptAESGCM(embedding, env.BIOMETRIC_ENCRYPTION_KEY);
  const dec = decryptAESGCM(enc, env.BIOMETRIC_ENCRYPTION_KEY);
  assert.equal(dec, embedding);

  assert.throws(() => {
    decryptAESGCM({ ...enc, authTag: Buffer.alloc(16).toString('base64') }, env.BIOMETRIC_ENCRYPTION_KEY);
  });
});

test('Ed25519 device key normalization and signature verification', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const normalized = normalizePublicKeyToPem(spkiPem, 'ed25519');

  const message = 'challenge-1:nonce-abc:session-xyz:1700000000';
  const signatureBase64 = crypto.sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64');

  assert.equal(
    verifyDeviceSignature({
      publicKeyPem: normalized,
      keyAlgorithm: 'ed25519',
      message,
      signatureBase64,
    }),
    true
  );

  assert.equal(
    verifyDeviceSignature({
      publicKeyPem: normalized,
      keyAlgorithm: 'ed25519',
      message: `${message}-tampered`,
      signatureBase64,
    }),
    false
  );

  // Verify SPKI DER fingerprint and frame hash determinism
  const fp = computeSpkiDerSha256Hex(normalized);
  assert.equal(fp.length, 64);
  assert.equal(computeFramesHash(['frame1', 'frame2']), computeFramesHash(['frame1', 'frame2']));
  assert.notEqual(computeFramesHash(['frame1', 'frame2']), computeFramesHash(['frame1', 'tampered']));
});

test('HMAC challenge signing detects tampering', () => {
  const payload = {
    challengeId: 'c1',
    sessionId: 's1',
    studentId: 'u1',
    nonce: 'n1',
    keyEpoch: 42,
  };
  const sig = signChallengePayload(payload);
  assert.equal(verifyChallengeSignature(payload, sig), true);
  assert.equal(verifyChallengeSignature({ ...payload, keyEpoch: 43 }, sig), false);
});

test('Institutional Google domain role resolution enforces pwioi.com, pw.live, and admin email', () => {
  assert.equal(resolveRoleFromEmail('connect@nitishsingh.in', { allowOpenTestRoles: false }), 'admin');
  assert.equal(resolveRoleFromEmail('faculty@pw.live', { allowOpenTestRoles: false }), 'teacher');
  assert.equal(resolveRoleFromEmail('student@pwioi.com', { allowOpenTestRoles: false }), 'student');
  assert.throws(() => resolveRoleFromEmail('outsider@gmail.com', { allowOpenTestRoles: false }));

  // Open testing mode allows any verified Google account as student or teacher
  assert.equal(resolveRoleFromEmail('tester@gmail.com', { allowOpenTestRoles: true }), 'student');
  assert.equal(
    resolveRoleFromEmail('tester@gmail.com', { allowOpenTestRoles: true, roleHint: 'teacher' }),
    'teacher'
  );
});

test('Risk policy engine evaluates independent signals properly', () => {
  const approved = evaluateVerificationPolicy({
    qrValid: true,
    deviceSignatureValid: true,
    hasClassroomReference: true,
    mlResult: {
      face: { face_detected: true, matched: true, confidence: 0.88 },
      liveness: { passed: true, score: 0.85, flags: [] },
      environment: { matched: true, confidence: 0.74 },
    },
  });
  assert.equal(approved.decision, 'approved');
  assert.equal(approved.riskLevel, 'low');

  const flaggedEnv = evaluateVerificationPolicy({
    qrValid: true,
    deviceSignatureValid: true,
    hasClassroomReference: true,
    mlResult: {
      face: { face_detected: true, matched: true, confidence: 0.84 },
      liveness: { passed: true, score: 0.82, flags: [] },
      environment: { matched: false, confidence: 0.25 },
    },
  });
  assert.equal(flaggedEnv.decision, 'flagged');
  assert.ok(flaggedEnv.riskFlags.includes('classroom_environment_mismatch'));

  const retry = evaluateVerificationPolicy({
    qrValid: true,
    deviceSignatureValid: true,
    hasClassroomReference: false,
    mlResult: {
      face: { face_detected: false, matched: false, confidence: 0 },
      liveness: { passed: false, score: 0, flags: [] },
      environment: { matched: false, confidence: 0 },
    },
  });
  assert.equal(retry.decision, 'retry_required');

  const diffPerson = evaluateVerificationPolicy({
    qrValid: true,
    deviceSignatureValid: true,
    hasClassroomReference: false,
    mlResult: {
      face: { face_detected: true, matched: false, confidence: 0.12 },
      liveness: { passed: true, score: 0.85, flags: [] },
      environment: { evaluated: false, matched: false, confidence: 0 },
    },
  });
  assert.equal(diffPerson.decision, 'rejected');
  assert.ok(diffPerson.riskFlags.includes('different_person_or_severe_mismatch'));
});

test('Sub-2-second rotating QR credential validates live frames and rejects screenshots >1.8s', async () => {
  const sessionId = '11111111-2222-3333-4444-555555555555';
  const t0 = 1798480520000;
  const frame = generateRotatingQrFrame(sessionId, 'SESS-ABC123', t0);
  assert.ok(frame.qrPayload.startsWith('pwatt://q/SESS-ABC123.'));

  // Valid immediately and up to 1.8s later
  assert.equal(verifyRotatingQrToken(sessionId, frame.qrToken, t0 + 900).valid, true);
  assert.equal(verifyRotatingQrToken(sessionId, frame.qrToken, t0 + 1800).valid, true);

  // Expired after 1.8s (blocks WhatsApp/screenshot sharing)
  const expired = verifyRotatingQrToken(sessionId, frame.qrToken, t0 + 1900);
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, 'qr_token_expired');

  // Tampered MAC fails
  const tampered = verifyRotatingQrToken(sessionId, `${frame.slot}.0000000000000000`, t0 + 100);
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, 'invalid_qr_token_mac');
});

test('Redis 10s rotating epoch key commitment and single-use GETDEL challenge prevent tampering & replay', async () => {
  const sessionId = '22222222-3333-4444-5555-666666666666';
  const studentId = '33333333-4444-5555-6666-777777777777';
  const deviceId = '44444444-5555-6666-7777-888888888888';

  const ch1 = await issueAttendanceChallenge({
    sessionId,
    studentId,
    deviceId,
    rotationSeconds: 10,
    gpsVerified: true,
    ultrasonicVerified: true,
  });

  // Wrong student rejected without consuming? Wait: GETDEL consumes on attempt; re-issue for tampering test
  const badSig = await consumeAndVerifyChallenge({
    challengeId: ch1.challengeId,
    sessionId,
    studentId,
    deviceId,
    nonce: ch1.nonce,
    serverSignature: '0'.repeat(64),
  });
  assert.equal(badSig.valid, false);

  const ch2 = await issueAttendanceChallenge({
    sessionId,
    studentId,
    deviceId,
    rotationSeconds: 10,
    gpsVerified: true,
    ultrasonicVerified: true,
  });

  const validRes = await consumeAndVerifyChallenge({
    challengeId: ch2.challengeId,
    sessionId,
    studentId,
    deviceId,
    nonce: ch2.nonce,
    serverSignature: ch2.serverSignature,
  });
  assert.equal(validRes.valid, true);
  assert.equal(validRes.challenge.ultrasonicVerified, true);

  // Replay attempt fails via atomic GETDEL
  const replayRes = await consumeAndVerifyChallenge({
    challengeId: ch2.challengeId,
    sessionId,
    studentId,
    deviceId,
    nonce: ch2.nonce,
    serverSignature: ch2.serverSignature,
  });
  assert.equal(replayRes.valid, false);
  assert.equal(replayRes.reason, 'challenge_expired_or_replayed');
});

test('RL reward shaping, vector math, and dynamic calibrated policy thresholds work accurately', () => {
  assert.equal(computeRlReward('approved', 'rejected'), -2.0);
  assert.equal(computeRlReward('flagged', 'approved'), 1.0);
  assert.equal(computeRlReward('flagged', 'rejected'), 1.0);
  assert.equal(computeRlReward('rejected', 'approved'), -1.0);
  assert.equal(computeRlReward('approved', 'approved'), 0.2);

  const unitA = normalizeVector([3, 4, 0]);
  const unitB = normalizeVector([3, 4, 0]);
  const ortho = normalizeVector([-4, 3, 0]);
  assert.ok(Math.abs(cosineSimilarityArrays(unitA, unitB) - 1) < 1e-6);
  assert.ok(Math.abs(cosineSimilarityArrays(unitA, ortho)) < 1e-6);

  const baseInput = {
    qrValid: true,
    deviceSignatureValid: true,
    hasClassroomReference: true,
    mlResult: {
      face: { face_detected: true, matched: true, confidence: 0.41 },
      liveness: { passed: true, score: 0.65, flags: [] },
      environment: { matched: true, confidence: 0.56 },
    },
  };

  // Rejected/flagged under stricter threshold, approved under calibrated threshold
  const strict = evaluateVerificationPolicy({
    ...baseInput,
    thresholds: {
      faceStrongThreshold: 0.45,
      faceBorderlineThreshold: 0.36,
      faceHardMismatchThreshold: 0.20,
      envContextThreshold: 0.52,
      livenessPassThreshold: 0.60,
    },
  });
  assert.equal(strict.decision, 'flagged');

  const relaxed = evaluateVerificationPolicy({
    ...baseInput,
    thresholds: {
      faceStrongThreshold: 0.39,
      faceBorderlineThreshold: 0.31,
      faceHardMismatchThreshold: 0.18,
      envContextThreshold: 0.52,
      livenessPassThreshold: 0.60,
    },
  });
  assert.equal(relaxed.decision, 'approved');
});

test('Mandatory GPS geofence blocks mocked locations, stale fixes, and off-campus coordinates', () => {
  const settings = {
    geofenceRequired: true,
    campusLatitude: 12.9716,
    campusLongitude: 77.5946,
    campusRadiusMeters: 300,
  };
  const nowMs = 1798480520000;

  assert.ok(Math.abs(haversineDistanceMeters(12.9716, 77.5946, 12.9716, 77.5946)) < 0.01);

  // Mocked location is unconditionally rejected
  const mocked = evaluateGeofence({
    location: {
      latitude: 12.9716,
      longitude: 77.5946,
      accuracyMeters: 10,
      isMocked: true,
      capturedAt: nowMs - 1000,
    },
    classroom: null,
    settings,
    nowMs,
  });
  assert.equal(mocked.ok, false);
  assert.equal(mocked.code, 'MOCK_LOCATION_DETECTED');

  // Inside campus passes
  const inside = evaluateGeofence({
    location: {
      latitude: 12.9722,
      longitude: 77.5949,
      accuracyMeters: 15,
      isMocked: false,
      capturedAt: nowMs - 2000,
    },
    classroom: null,
    settings,
    nowMs,
  });
  assert.equal(inside.ok, true);
  assert.equal(inside.verified, true);
  assert.equal(inside.targetSource, 'campus');

  // Off-campus (~3.5 km away) fails
  const outside = evaluateGeofence({
    location: {
      latitude: 13.005,
      longitude: 77.61,
      accuracyMeters: 15,
      isMocked: false,
      capturedAt: nowMs - 1000,
    },
    classroom: null,
    settings,
    nowMs,
  });
  assert.equal(outside.ok, false);
  assert.equal(outside.code, 'OUTSIDE_CAMPUS_GEOFENCE');

  // Approximate indoor GPS accuracy (~280m) still accepted inside campus zone
  const indoorApprox = evaluateGeofence({
    location: {
      latitude: 12.9722,
      longitude: 77.5949,
      accuracyMeters: 280,
      isMocked: false,
      capturedAt: nowMs - 1500,
    },
    classroom: null,
    settings,
    nowMs,
  });
  assert.equal(indoorApprox.ok, true);
  assert.equal(indoorApprox.verified, true);

  // Fail-closed when unconfigured
  const unconfigured = evaluateGeofence({
    location: {
      latitude: 12.9716,
      longitude: 77.5946,
      accuracyMeters: 10,
      isMocked: false,
      capturedAt: nowMs - 1000,
    },
    classroom: null,
    settings: { geofenceRequired: true, campusLatitude: null, campusLongitude: null },
    nowMs,
  });
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.code, 'GEOFENCE_NOT_CONFIGURED');
});

test('Near-ultrasonic 18.2-19.6 kHz HMAC frames validate within 5.5s and include CRC6', () => {
  const sessionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const t0 = 1798480520000;
  const frame = generateUltrasonicFrame(sessionId, t0);
  assert.match(frame.code, /^[0-7]{6}$/);
  assert.equal(frame.packetDigits.length, 8);
  assert.deepEqual(
    frame.packetDigits.slice(6),
    computeUltrasonicCrc6(frame.packetDigits.slice(0, 6))
  );

  // Valid immediately and within prior-slot overlap
  assert.equal(verifyUltrasonicCode(sessionId, frame.code, t0 + 1500).valid, true);
  assert.equal(verifyUltrasonicCode(sessionId, frame.code, t0 + 3500).valid, true);

  // Expired after > 5.5s
  const expired = verifyUltrasonicCode(sessionId, frame.code, t0 + 8000);
  assert.equal(expired.valid, false);

  // Tampered digit fails
  const bad = `${(Number(frame.code[0]) + 1) % 8}${frame.code.slice(1)}`;
  assert.equal(verifyUltrasonicCode(sessionId, bad, t0 + 500).valid, false);
});

test('Mobile OAuth returnUrl validation blocks open redirects, prod exp://, and binds JWT tokenVersion & clientType', async () => {
  assert.equal(isValidMobileReturnUrl('pwatt://auth-callback', { allowDevSchemes: false }), true);
  assert.equal(isValidMobileReturnUrl('pwatt://other-app', { allowDevSchemes: false }), false);
  assert.equal(
    isValidMobileReturnUrl('exp://192.168.1.10:8081/--/auth-callback', { allowDevSchemes: false }),
    false
  );
  assert.equal(
    isValidMobileReturnUrl('http://localhost:8081/auth-callback', { allowDevSchemes: false }),
    false
  );

  // Dev schemes allowed when explicitly enabled
  assert.equal(
    isValidMobileReturnUrl('exp://192.168.1.10:8081/--/auth-callback', { allowDevSchemes: true }),
    true
  );
  assert.equal(
    isValidMobileReturnUrl('http://localhost:8081/auth-callback', { allowDevSchemes: true }),
    true
  );
  assert.equal(
    isValidMobileReturnUrl('http://127.0.0.1:8081/auth-callback', { allowDevSchemes: true }),
    true
  );

  // Open redirect / phishing hostnames & credentials must be rejected
  assert.equal(isValidMobileReturnUrl('http://localhost.attacker.com/steal', { allowDevSchemes: true }), false);
  assert.equal(isValidMobileReturnUrl('http://localhost@attacker.com/steal', { allowDevSchemes: true }), false);
  assert.equal(isValidMobileReturnUrl('https://evil.example/callback', { allowDevSchemes: true }), false);
  assert.equal(isValidMobileReturnUrl('javascript:alert(1)', { allowDevSchemes: true }), false);

  const mobileJwt = await issueAppToken({
    sub: 'user-1',
    email: 's@pwioi.com',
    role: 'student',
    clientType: 'mobile',
    tokenVersion: 3,
  });
  const webJwt = await issueAppToken({
    sub: 'user-1',
    email: 's@pwioi.com',
    role: 'student',
    clientType: 'web',
    tokenVersion: 1,
  });

  const decodedMobile = await verifyAppToken(mobileJwt);
  const decodedWeb = await verifyAppToken(webJwt);
  assert.equal(decodedMobile.clientType, 'mobile');
  assert.equal(decodedMobile.tv, 3);
  assert.equal(decodedWeb.clientType, 'web');
  assert.equal(decodedWeb.tv, 1);
});

test('PKCE mobile auth code is single-use via Redis GETDEL', async () => {
  const code = `test-code-${crypto.randomBytes(12).toString('hex')}`;
  await storeMobileAuthCode({
    code,
    token: 'jwt-123',
    user: { id: 'u1', role: 'student' },
    requiresRegistration: false,
    codeChallenge: 'challenge-abc',
  });
  const first = await consumeMobileAuthCode(code);
  assert.equal(first?.token, 'jwt-123');
  assert.equal(first?.codeChallenge, 'challenge-abc');
  const replay = await consumeMobileAuthCode(code);
  assert.equal(replay, null);
});

test('Uploaded image validation rejects zero bytes & tiny images and accepts valid >=480px JPEGs', async () => {
  const zeroBytesB64 = Buffer.alloc(200).toString('base64');
  const zeroCheck = await validateUploadedImageBase64(zeroBytesB64);
  assert.equal(zeroCheck.ok, false);

  const tinyBuf = await sharp({
    create: { width: 120, height: 120, channels: 3, background: { r: 100, g: 120, b: 140 } },
  })
    .jpeg()
    .toBuffer();
  const tinyCheck = await validateUploadedImageBase64(tinyBuf.toString('base64'));
  assert.equal(tinyCheck.ok, false);

  const validBuf = await sharp({
    create: { width: 640, height: 480, channels: 3, background: { r: 100, g: 120, b: 140 } },
  })
    .jpeg()
    .toBuffer();
  const validCheck = await validateUploadedImageBase64(validBuf.toString('base64'));
  assert.equal(validCheck.ok, true);
  assert.equal(validCheck.meta.width, 640);

  const thumbB64 = await createThumbnailBase64(validBuf.toString('base64'), { width: 320 });
  const thumbMeta = await sharp(Buffer.from(thumbB64, 'base64')).metadata();
  assert.equal(thumbMeta.width, 320);
});

test('Geofence allows null location only when geofenceRequired is disabled', () => {
  const allowedWhenDisabled = evaluateGeofence({
    location: null,
    classroom: null,
    settings: { geofenceRequired: false, campusLatitude: null, campusLongitude: null },
  });
  assert.equal(allowedWhenDisabled.ok, true);
  assert.equal(allowedWhenDisabled.verified, false);

  const rejectedWhenEnabled = evaluateGeofence({
    location: null,
    classroom: null,
    settings: { geofenceRequired: true, campusLatitude: null, campusLongitude: null },
  });
  assert.equal(rejectedWhenEnabled.ok, false);
  assert.equal(rejectedWhenEnabled.code, 'LOCATION_REQUIRED');
});

test('Empty/malformed Authorization header never falls back to session cookie (CSRF guard)', () => {
  const cookieHeader = `${SESSION_COOKIE_NAME}=secret-cookie-jwt`;
  assert.equal(
    extractAuthToken({ headers: { authorization: 'Bearer ', cookie: cookieHeader } }),
    null
  );
  assert.equal(
    extractAuthToken({ headers: { authorization: 'Basic abc', cookie: cookieHeader } }),
    null
  );
  assert.equal(
    extractAuthToken({ headers: { authorization: 'Bearer valid.jwt.tok', cookie: cookieHeader } }),
    'valid.jwt.tok'
  );
  assert.equal(extractAuthToken({ headers: { cookie: cookieHeader } }), 'secret-cookie-jwt');
});

test('CORS origin wildcard restricts matching strictly to single DNS label characters', () => {
  assert.equal(isOriginAllowed('https://preview-123.vercel.app', 'https://*.vercel.app'), true);
  assert.equal(
    isOriginAllowed('https://evil.com/x.vercel.app', 'https://*.vercel.app'),
    false
  );
  assert.equal(
    isOriginAllowed('https://a.b.vercel.app', 'https://*.vercel.app'),
    false
  );
});

test('Missing classroom reference flags instead of auto-approving in policy engine', () => {
  const missingRoom = evaluateVerificationPolicy({
    qrValid: true,
    deviceSignatureValid: true,
    hasClassroomReference: false,
    mlResult: {
      face: { face_detected: true, matched: true, confidence: 0.90 },
      liveness: { passed: true, score: 0.90, flags: [] },
      environment: { evaluated: false, matched: false, confidence: 0 },
    },
  });
  assert.equal(missingRoom.decision, 'flagged');
  assert.ok(missingRoom.riskFlags.includes('classroom_reference_not_configured'));
});

test('iOS App Attest stub fails closed even if payload contains fake bytes', async () => {
  const res = await verifyNativeAppAttestation({
    platform: 'ios',
    attestationToken: Buffer.alloc(64, 0x41).toString('base64'),
  });
  if (res.configured) {
    assert.equal(res.ok, false);
  } else {
    assert.equal(res.status, 'attestation_unconfigured');
  }
});
