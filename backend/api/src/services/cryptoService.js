/**
 * @fileoverview Cryptographic helpers for:
 * - AES-256-GCM encryption/decryption of biometric embeddings and OAuth tokens
 * - HMAC-SHA256 signing & verification of rotating QR challenge keys
 * - Ed25519 & ECDSA P-256 verification of student device signatures
 * - JWT issuance and verification via jose
 */
import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose'; // it could be done with jsonwebtoken, but jose is more modern and supports async crypto APIs
import { env } from '../config/env.js';

const jwtKey = new TextEncoder().encode(env.JWT_SECRET);

/**
 * Encrypts sensitive plaintext using AES-256-GCM with a random 12-byte IV.
 * @param {string} plaintext
 * @param {string} hexKey 64-character hex string (32 bytes)
 * @returns {{ ciphertext: string, iv: string, authTag: string }}
 */
export function encryptAESGCM(plaintext, hexKey) {
  const key = Buffer.from(hexKey, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

/**
 * Decrypts AES-256-GCM ciphertext. Throws if authentication tag verification fails.
 * @param {{ ciphertext: string, iv: string, authTag: string }} payload
 * @param {string} hexKey 64-character hex string (32 bytes)
 * @returns {string}
 */
export function decryptAESGCM({ ciphertext, iv, authTag }, hexKey) {
  const key = Buffer.from(hexKey, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/**
 * Canonicalizes a JSON payload and signs it with HMAC-SHA256 using QR_SIGNING_SECRET.
 * @param {Record<string, unknown>} payload
 * @returns {string} Hex signature
 */
export function signChallengePayload(payload) {
  const canonical = canonicalJSON(payload);
  return crypto.createHmac('sha256', env.QR_SIGNING_SECRET).update(canonical).digest('hex');
}

/**
 * Verifies an HMAC-SHA256 challenge signature in constant time.
 * @param {Record<string, unknown>} payload
 * @param {string} signatureHex
 * @returns {boolean}
 */
export function verifyChallengeSignature(payload, signatureHex) {
  if (!signatureHex || typeof signatureHex !== 'string') return false;
  const expected = signChallengePayload(payload);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signatureHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Deterministic key-sorted JSON serialization for cryptographic signing.
 * @param {unknown} obj
 * @returns {string}
 */
export function canonicalJSON(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonicalJSON).join(',')}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(obj[k])}`).join(',')}}`;
}

/**
 * Wraps a raw 32-byte Ed25519 public key into a standard SPKI PEM string if needed.
 * Allows mobile clients to submit either SPKI PEM or raw base64 32-byte Ed25519 keys.
 * @param {string} publicKeyInput
 * @param {string} algorithm
 * @returns {string}
 */
export function normalizePublicKeyToPem(publicKeyInput, algorithm = 'ed25519') {
  const trimmed = publicKeyInput.trim();
  if (trimmed.includes('-----BEGIN PUBLIC KEY-----')) {
    // Validate that Node crypto can parse the PEM
    crypto.createPublicKey(trimmed);
    return trimmed;
  }

  if (algorithm === 'ed25519') {
    const raw = Buffer.from(trimmed, 'base64');
    if (raw.length !== 32) {
      throw new Error('Raw Ed25519 public key must be 32 bytes base64-encoded');
    }
    // ASN.1 SPKI prefix for Ed25519 (OID 1.3.101.112)
    const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
    const spkiDer = Buffer.concat([spkiPrefix, raw]);
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    return keyObj.export({ format: 'pem', type: 'spki' }).toString();
  }

  if (algorithm === 'ecdsa-p256') {
    // Expect uncompressed 65-byte SEC1 point (0x04 || X || Y) in base64 or SPKI DER in base64
    const buf = Buffer.from(trimmed, 'base64');
    if (buf.length === 65 && buf[0] === 0x04) {
      const spkiPrefix = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
      const spkiDer = Buffer.concat([spkiPrefix, buf]);
      const keyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
      return keyObj.export({ format: 'pem', type: 'spki' }).toString();
    }
    const keyObj = crypto.createPublicKey({ key: buf, format: 'der', type: 'spki' });
    return keyObj.export({ format: 'pem', type: 'spki' }).toString();
  }

  throw new Error(`Unsupported key algorithm: ${algorithm}`);
}

/**
 * Verifies a cryptographic device signature against the stored SPKI PEM public key.
 * @param {object} params
 * @param {string} params.publicKeyPem
 * @param {string} params.keyAlgorithm 'ed25519' | 'ecdsa-p256'
 * @param {string} params.message Canonical string signed by the device
 * @param {string} params.signatureBase64 Base64 signature
 * @returns {boolean}
 */
export function verifyDeviceSignature({ publicKeyPem, keyAlgorithm, message, signatureBase64 }) {
  try {
    const publicKey = crypto.createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(signatureBase64, 'base64');
    const msgBuf = Buffer.from(message, 'utf8');

    if (keyAlgorithm === 'ed25519') {
      return crypto.verify(null, msgBuf, publicKey, sigBuf);
    }
    if (keyAlgorithm === 'ecdsa-p256') {
      return crypto.verify('sha256', msgBuf, publicKey, sigBuf);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Issues a signed application JWT for an authenticated user.
 * @param {{ sub: string, email: string, role: string, clientType?: 'web' | 'mobile', tokenVersion?: number }} claims
 * @returns {Promise<string>}
 */
export async function issueAppToken(claims) {
  return new SignJWT({
    email: claims.email,
    role: claims.role,
    clientType: claims.clientType === 'mobile' ? 'mobile' : 'web',
    tv: claims.tokenVersion ?? 1,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(jwtKey);
}

/**
 * Verifies an application JWT and returns its payload.
 * @param {string} token
 */
export async function verifyAppToken(token) {
  const { payload } = await jwtVerify(token, jwtKey);
  return payload;
}

/**
 * Computes a lowercase hex SHA-256 digest of a UTF-8 string or Buffer.
 * @param {string | Buffer} input
 * @returns {string}
 */
export function computeSha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/**
 * Computes the SHA-256 fingerprint over the DER-encoded SPKI public key
 * so mobile and server fingerprints match byte-for-byte.
 * @param {string} publicKeyPem
 * @returns {string}
 */
export function computeSpkiDerSha256Hex(publicKeyPem) {
  const der = crypto.createPublicKey(publicKeyPem).export({ format: 'der', type: 'spki' });
  return computeSha256Hex(der);
}

/**
 * Computes a deterministic SHA-256 digest over an array of base64 frames
 * so the device signature cryptographically binds the exact captured images.
 * @param {string[]} framesBase64
 * @returns {string}
 */
export function computeFramesHash(framesBase64) {
  return computeSha256Hex(framesBase64.join('|'));
}
