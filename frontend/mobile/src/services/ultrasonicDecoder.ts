/**
 * @fileoverview Hann-Windowed Goertzel Decoder for Continuous-Phase Near-Ultrasonic Audio (18.2–19.6 kHz).
 *
 * Matches `UltrasonicBeaconPlayer` & `ultrasonicService.js`:
 * - Frequencies: [18200, 18400, 18600, 18800, 19000, 19200, 19400, 19600] Hz
 * - Sequential Sync: Sync1 = 19.6 kHz (70 ms) -> Sync2 = 18.2 kHz (70 ms)
 * - Symbols: 8 FSK symbols of 65 ms each (6 HMAC octal data digits + 2 CRC6 digits)
 */

export const ULTRASONIC_FREQS = [18200, 18400, 18600, 18800, 19000, 19200, 19400, 19600];
const SYNC_MS = 70;
const SYMBOL_MS = 65;
const SYMBOL_ANALYSIS_MS = 42;
const SEARCH_HOP_MS = 12;

export interface DecodedUltrasonicResult {
  code: string;
  confidence: number;
  avgSnr: number;
}

/**
 * Computes the 6-bit CRC (poly x^6 + x + 1, init 0x2A) matching backend `computeUltrasonicCrc6`.
 */
export function computeUltrasonicCrc6(dataDigits: number[]): [number, number] {
  let crc = 0x2a;
  for (let i = 0; i < 6; i += 1) {
    const val = dataDigits[i] & 0x07;
    for (let bit = 2; bit >= 0; bit -= 1) {
      const b = (val >> bit) & 1;
      const top = (crc >> 5) & 1;
      crc = ((crc << 1) | b) & 0x3f;
      if (top) {
        crc ^= 0x03;
      }
    }
  }
  return [(crc >> 3) & 0x07, crc & 0x07];
}

/**
 * Converts Base64-encoded little-endian signed 16-bit PCM bytes into normalized [-1, 1] Float32 samples.
 */
export function decodePcmBase64ToFloat32(pcmBase64: string): Float32Array {
  const binary = atob(pcmBase64);
  const sampleCount = Math.floor(binary.length / 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const lo = binary.charCodeAt(i * 2);
    const hi = binary.charCodeAt(i * 2 + 1);
    let val = (hi << 8) | lo;
    if (val >= 0x8000) val -= 0x10000;
    out[i] = val / 32768;
  }
  return out;
}

/**
 * Computes Hann-windowed Goertzel spectral power at `targetFreqHz`.
 */
export function goertzelPower(
  samples: Float32Array,
  startIdx: number,
  length: number,
  targetFreqHz: number,
  sampleRate: number
): number {
  if (targetFreqHz >= sampleRate / 2) return 0;
  const end = Math.min(samples.length, startIdx + length);
  const n = end - startIdx;
  if (n < 16) return 0;

  const omega = (2 * Math.PI * targetFreqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q0 = 0;
  let q1 = 0;
  let q2 = 0;

  for (let k = 0; k < n; k += 1) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (n - 1)));
    const x = samples[startIdx + k] * w;
    q0 = coeff * q1 - q2 + x;
    q2 = q1;
    q1 = q0;
  }

  const power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
  return power / (n * n);
}

function measureAllBins(
  samples: Float32Array,
  startIdx: number,
  length: number,
  sampleRate: number
): number[] {
  const powers = new Array<number>(ULTRASONIC_FREQS.length);
  for (let i = 0; i < ULTRASONIC_FREQS.length; i += 1) {
    powers[i] = goertzelPower(samples, startIdx, length, ULTRASONIC_FREQS[i], sampleRate);
  }
  return powers;
}

function medianPower(powers: number[]): number {
  const sorted = [...powers].sort((a, b) => a - b);
  return (sorted[3] + sorted[4]) / 2;
}

/**
 * Scans a raw mono PCM buffer for a valid CRC-verified 18.2–19.6 kHz acoustic challenge token.
 */
export function decodeUltrasonicPacket(
  samples: Float32Array,
  sampleRate: number
): DecodedUltrasonicResult | null {
  if (!samples || sampleRate < 40000) return null;

  const analysisSamples = Math.floor((sampleRate * SYMBOL_ANALYSIS_MS) / 1000);
  const hopSamples = Math.floor((sampleRate * SEARCH_HOP_MS) / 1000);
  const syncSamples = Math.floor((sampleRate * SYNC_MS) / 1000);
  const symbolSamples = Math.floor((sampleRate * SYMBOL_MS) / 1000);
  const packetBodySamples = 8 * symbolSamples;

  if (samples.length < 2 * syncSamples + packetBodySamples) return null;

  // Step 1: Rank candidate sequential Sync1 (19.6 kHz) -> Sync2 (18.2 kHz) transitions
  const candidates: Array<{ sync2CenterIdx: number; score: number }> = [];
  const maxSync2Start = samples.length - packetBodySamples - analysisSamples;

  for (let sync2Idx = syncSamples; sync2Idx <= maxSync2Start; sync2Idx += hopSamples) {
    const sync1Idx = sync2Idx - syncSamples;
    const p1 = measureAllBins(samples, sync1Idx, analysisSamples, sampleRate);
    const p2 = measureAllBins(samples, sync2Idx, analysisSamples, sampleRate);

    const snr1 = p1[7] / Math.max(medianPower(p1), 1e-14);
    const snr2 = p2[0] / Math.max(medianPower(p2), 1e-14);
    const score = Math.min(snr1, snr2);

    if (score >= 1.8) {
      candidates.push({
        sync2CenterIdx: sync2Idx + Math.floor(analysisSamples / 2),
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // Keep distinct peaks spaced by >= 90ms so even rare [7,0] in data cannot crowd out real sync
  const peaks: Array<{ sync2CenterIdx: number; score: number }> = [];
  const minPeakSpacing = Math.floor(sampleRate * 0.09);
  for (const c of candidates) {
    if (peaks.every((p) => Math.abs(p.sync2CenterIdx - c.sync2CenterIdx) > minPeakSpacing)) {
      peaks.push(c);
      if (peaks.length >= 12) break;
    }
  }

  // Step 2: Try fine symbol timing offsets around each Sync2 end edge
  const fineOffsetsMs = [0, 6, -6, 12, -12, 18, -18];
  const halfSync = Math.floor(syncSamples / 2);
  const symbolCenterMargin = Math.floor((symbolSamples - analysisSamples) / 2);

  for (const peak of peaks) {
    for (const offsetMs of fineOffsetsMs) {
      const offsetSamples = Math.round((sampleRate * offsetMs) / 1000);
      const bodyStart = peak.sync2CenterIdx + halfSync + offsetSamples;
      if (bodyStart < 0 || bodyStart + packetBodySamples > samples.length) continue;

      const digits: number[] = [];
      let sumSnr = 0;
      let minSnr = Infinity;

      for (let s = 0; s < 8; s += 1) {
        const winStart = bodyStart + s * symbolSamples + symbolCenterMargin;
        const powers = measureAllBins(samples, winStart, analysisSamples, sampleRate);

        let bestIdx = 0;
        let bestVal = -1;
        let secondVal = -1;
        for (let b = 0; b < powers.length; b += 1) {
          if (powers[b] > bestVal) {
            secondVal = bestVal;
            bestVal = powers[b];
            bestIdx = b;
          } else if (powers[b] > secondVal) {
            secondVal = powers[b];
          }
        }

        const snr = bestVal / Math.max(secondVal, 1e-14);
        digits.push(bestIdx);
        sumSnr += snr;
        if (snr < minSnr) minSnr = snr;
      }

      const avgSnr = sumSnr / 8;
      if (avgSnr < 1.45 || minSnr < 1.08) continue;

      const dataDigits = digits.slice(0, 6);
      const [c0, c1] = computeUltrasonicCrc6(dataDigits);
      if (c0 === digits[6] && c1 === digits[7]) {
        const confidence = Math.min(100, Math.round(avgSnr * 12));
        return {
          code: dataDigits.join(''),
          confidence,
          avgSnr: Number(avgSnr.toFixed(2)),
        };
      }
    }
  }

  return null;
}
