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
  generateRotatingQrFrame,
  verifyRotatingQrToken,
  redis,
} from '../src/services/redisService.js';
import { env } from '../src/config/env.js';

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

  await redis.quit();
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

test('Mobile OAuth returnUrl validation blocks open redirects and JWT clientType binds mobile vs web', async () => {
  assert.equal(isValidMobileReturnUrl('pwatt://auth-callback'), true);
  assert.equal(isValidMobileReturnUrl('exp://192.168.1.10:8081/--/auth-callback'), true);
  assert.equal(isValidMobileReturnUrl('http://localhost:8081/auth-callback'), true);
  assert.equal(isValidMobileReturnUrl('http://127.0.0.1:8081/auth-callback'), true);

  // Open redirect / phishing hostnames & credentials must be rejected
  assert.equal(isValidMobileReturnUrl('http://localhost.attacker.com/steal'), false);
  assert.equal(isValidMobileReturnUrl('http://localhost@attacker.com/steal'), false);
  assert.equal(isValidMobileReturnUrl('https://evil.example/callback'), false);
  assert.equal(isValidMobileReturnUrl('javascript:alert(1)'), false);

  const mobileJwt = await issueAppToken({
    sub: 'user-1',
    email: 's@pwioi.com',
    role: 'student',
    clientType: 'mobile',
  });
  const webJwt = await issueAppToken({
    sub: 'user-1',
    email: 's@pwioi.com',
    role: 'student',
    clientType: 'web',
  });

  const decodedMobile = await verifyAppToken(mobileJwt);
  const decodedWeb = await verifyAppToken(webJwt);
  assert.equal(decodedMobile.clientType, 'mobile');
  assert.equal(decodedWeb.clientType, 'web');
});
