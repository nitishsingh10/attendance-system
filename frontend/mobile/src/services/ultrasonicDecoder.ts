/**
 * @fileoverview Hann-Windowed Goertzel Decoder for Near-Ultrasonic Audio Challenges (18.2–19.6 kHz).
 *
 * Matches the backend `ultrasonicService.js` and Web Audio `UltrasonicBeaconPlayer` specs:
 * - Frequencies: [18200, 18400, 18600, 18800, 19000, 19200, 19400, 19600] Hz
 * - Preamble: 90 ms simultaneous dual-tone (18.2 kHz + 19.6 kHz)
 * - Symbols: 8 FSK symbols of 65 ms each (6 HMAC octal data digits + 2 CRC6 digits)
 *
 * Pure TypeScript with zero native dependencies so the exact DSP math is unit-tested in Node.
 */

export const ULTRASONIC_FREQS = [18200, 18400, 18600, 18800, 19000, 19200, 19400, 19600];
const PREAMBLE_MS = 90;
const SYMBOL_MS = 65;
const SYMBOL_ANALYSIS_MS = 45;
const PREAMBLE_SEARCH_HOP_MS = 12;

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
    // Hann window removes step-edge spectral sidelobes from surrounding voice/noise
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

function medianOfMiddleBins(powers: number[]): number {
  const mid = powers.slice(1, 7).sort((a, b) => a - b);
  return (mid[2] + mid[3]) / 2;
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
  const hopSamples = Math.floor((sampleRate * PREAMBLE_SEARCH_HOP_MS) / 1000);
  const preambleSamples = Math.floor((sampleRate * PREAMBLE_MS) / 1000);
  const symbolSamples = Math.floor((sampleRate * SYMBOL_MS) / 1000);
  const packetBodySamples = 8 * symbolSamples;

  if (samples.length < preambleSamples + packetBodySamples) return null;

  // Step 1: Rank candidate dual-tone sync preamble windows (18.2 kHz + 19.6 kHz)
  const candidates: Array<{ centerIdx: number; score: number }> = [];
  const maxPreambleStart = samples.length - packetBodySamples - analysisSamples;

  for (let idx = 0; idx <= maxPreambleStart; idx += hopSamples) {
    const powers = measureAllBins(samples, idx, analysisSamples, sampleRate);
    const noiseFloor = Math.max(medianOfMiddleBins(powers), 1e-13);
    const dualMin = Math.min(powers[0], powers[7]);
    const score = dualMin / noiseFloor;
    if (score >= 2.2) {
      candidates.push({ centerIdx: idx + Math.floor(analysisSamples / 2), score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // Deduplicate close candidates within 180 ms and keep top 8 distinct peaks
  const peaks: Array<{ centerIdx: number; score: number }> = [];
  const minPeakSpacing = Math.floor(sampleRate * 0.18);
  for (const c of candidates) {
    if (peaks.every((p) => Math.abs(p.centerIdx - c.centerIdx) > minPeakSpacing)) {
      peaks.push(c);
      if (peaks.length >= 8) break;
    }
  }

  // Step 2: Try fine symbol timing offsets around each preamble peak
  const fineOffsetsMs = [0, 6, -6, 12, -12, 18, -18];
  const halfPreamble = Math.floor(preambleSamples / 2);
  const symbolCenterMargin = Math.floor((symbolSamples - analysisSamples) / 2);

  for (const peak of peaks) {
    for (const offsetMs of fineOffsetsMs) {
      const offsetSamples = Math.round((sampleRate * offsetMs) / 1000);
      const bodyStart = peak.centerIdx + halfPreamble + offsetSamples;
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

        const snr = bestVal / Math.max(secondVal, 1e-13);
        digits.push(bestIdx);
        sumSnr += snr;
        if (snr < minSnr) minSnr = snr;
      }

      const avgSnr = sumSnr / 8;
      if (avgSnr < 1.5 || minSnr < 1.1) continue;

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
