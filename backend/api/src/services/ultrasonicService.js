/**
 * @fileoverview Near-Ultrasonic Acoustic Challenge Service (18.2–19.6 kHz).
 *
 * Defeats live video-call QR proxy attempts (Zoom/Meet/WhatsApp):
 * Standard VoIP/video-call codecs low-pass filter and cancel frequencies above ~8–16 kHz.
 * Only devices physically inside the lecture hall can hear the 18.2–19.6 kHz FSK acoustic
 * token transmitted by the teacher's projector display.
 *
 * Protocol:
 * - Band: 8 tones in 18,200–19,600 Hz (200 Hz separation)
 * - Rotation: every `ULTRASONIC_SLOT_MS` (3,000 ms), accepted up to `ULTRASONIC_MAX_AGE_MS` (5,500 ms)
 * - Payload: 6 octal digits (`0`–`7`, 18-bit HMAC derived from `QR_SIGNING_SECRET`, `sessionId`, `slot`)
 * - Integrity: 2-digit 6-bit CRC checksum appended for acoustic packet modulation (`8` tones total)
 */
import crypto from 'node:crypto';
import { env } from '../config/env.js';

export const ULTRASONIC_FREQS = [18200, 18400, 18600, 18800, 19000, 19200, 19400, 19600];
export const ULTRASONIC_SLOT_MS = 3000;
export const ULTRASONIC_MAX_AGE_MS = 5500;

/**
 * Computes a deterministic 6-bit CRC (polynomial 0x43, init 0x2A) over 6 octal digits.
 * Returns two octal checksum digits `[c0, c1]`.
 */
export function computeUltrasonicCrc6(dataDigits) {
  if (!Array.isArray(dataDigits) || dataDigits.length !== 6) {
    throw new Error('Ultrasonic CRC requires exactly 6 octal digits');
  }
  let crc = 0x2a;
  for (let i = 0; i < 6; i += 1) {
    const val = dataDigits[i] & 0x07;
    for (let bit = 2; bit >= 0; bit -= 1) {
      const b = (val >> bit) & 1;
      const top = (crc >> 5) & 1;
      crc = ((crc << 1) | b) & 0x3f;
      if (top) {
        crc ^= 0x03; // x^6 + x + 1 -> lower 6 bits 0x03
      }
    }
  }
  return [(crc >> 3) & 0x07, crc & 0x07];
}

/**
 * Derives the current 6-octal-digit rotating ultrasonic code + full 8-symbol modulated digits
 * (6 data + 2 CRC) for a session and 3-second slot.
 */
export function generateUltrasonicFrame(sessionId, nowMs = Date.now()) {
  const slot = Math.floor(nowMs / ULTRASONIC_SLOT_MS);
  const digest = crypto
    .createHmac('sha256', env.QR_SIGNING_SECRET)
    .update(`ultrasonic:${sessionId}:${slot}`)
    .digest();

  const val18 = ((digest[0] << 16) | (digest[1] << 8) | digest[2]) & 0x3ffff;
  const dataDigits = [];
  for (let i = 5; i >= 0; i -= 1) {
    dataDigits.push((val18 >> (i * 3)) & 0x07);
  }
  const crcDigits = computeUltrasonicCrc6(dataDigits);
  const code = dataDigits.join('');
  const packetDigits = [...dataDigits, ...crcDigits];

  return {
    slot,
    code,
    packetDigits,
    freqs: ULTRASONIC_FREQS,
    slotMs: ULTRASONIC_SLOT_MS,
  };
}

/**
 * Verifies a student-decoded 6-octal-digit ultrasonic code against the active slot
 * or immediate prior slot within `ULTRASONIC_MAX_AGE_MS`.
 */
export function verifyUltrasonicCode(sessionId, decodedCode, nowMs = Date.now()) {
  if (!decodedCode || typeof decodedCode !== 'string') {
    return { valid: false, reason: 'missing_ultrasonic_token' };
  }
  const cleaned = decodedCode.trim();
  if (!/^[0-7]{6}$/.test(cleaned)) {
    return { valid: false, reason: 'malformed_ultrasonic_token' };
  }

  const currentSlot = Math.floor(nowMs / ULTRASONIC_SLOT_MS);
  const candidateSlots = [currentSlot, currentSlot - 1];
  const submittedBuf = Buffer.from(cleaned, 'utf8');

  for (const slot of candidateSlots) {
    const slotStartMs = slot * ULTRASONIC_SLOT_MS;
    const ageMs = nowMs - slotStartMs;
    if (ageMs < -1000 || ageMs > ULTRASONIC_MAX_AGE_MS) {
      continue;
    }

    const digest = crypto
      .createHmac('sha256', env.QR_SIGNING_SECRET)
      .update(`ultrasonic:${sessionId}:${slot}`)
      .digest();
    const val18 = ((digest[0] << 16) | (digest[1] << 8) | digest[2]) & 0x3ffff;
    const digits = [];
    for (let i = 5; i >= 0; i -= 1) {
      digits.push((val18 >> (i * 3)) & 0x07);
    }
    const expectedBuf = Buffer.from(digits.join(''), 'utf8');
    if (
      submittedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(submittedBuf, expectedBuf)
    ) {
      return { valid: true, slot, ageMs };
    }
  }

  return { valid: false, reason: 'invalid_or_expired_ultrasonic_token' };
}
