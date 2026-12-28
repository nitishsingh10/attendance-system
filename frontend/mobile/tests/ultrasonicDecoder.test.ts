import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ULTRASONIC_FREQS,
  computeUltrasonicCrc6,
  decodePcmBase64ToFloat32,
  decodeUltrasonicPacket,
} from '../src/services/ultrasonicDecoder.ts';

function synthesizeUltrasonicBuffer({
  digits,
  sampleRate = 48000,
  leadingSilenceMs = 175,
  noiseAmplitude = 0.04,
  stripUltrasonic = false,
}: {
  digits: number[];
  sampleRate?: number;
  leadingSilenceMs?: number;
  noiseAmplitude?: number;
  stripUltrasonic?: boolean;
}): Float32Array {
  const crc = computeUltrasonicCrc6(digits);
  const fullDigits = [...digits, ...crc];
  const preambleMs = 90;
  const symbolMs = 65;
  const rampMs = 6;
  const trailingMs = 180;

  const totalMs = leadingSilenceMs + preambleMs + fullDigits.length * symbolMs + trailingMs;
  const totalSamples = Math.floor((sampleRate * totalMs) / 1000);
  const buf = new Float32Array(totalSamples);

  const addTone = (freqHz: number, startMs: number, durMs: number, amp: number) => {
    if (stripUltrasonic && freqHz > 16000) return;
    const s0 = Math.floor((sampleRate * startMs) / 1000);
    const s1 = Math.min(totalSamples, Math.floor((sampleRate * (startMs + durMs)) / 1000));
    const rampSamples = Math.floor((sampleRate * rampMs) / 1000);
    for (let i = s0; i < s1; i += 1) {
      const local = i - s0;
      const rem = s1 - 1 - i;
      let env = 1;
      if (local < rampSamples) env = local / rampSamples;
      else if (rem < rampSamples) env = rem / rampSamples;
      buf[i] += amp * env * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    }
  };

  let cursor = leadingSilenceMs;
  addTone(ULTRASONIC_FREQS[0], cursor, preambleMs, 0.22);
  addTone(ULTRASONIC_FREQS[7], cursor, preambleMs, 0.22);
  cursor += preambleMs;

  for (const d of fullDigits) {
    addTone(ULTRASONIC_FREQS[d], cursor, symbolMs, 0.36);
    cursor += symbolMs;
  }

  // Deterministic pseudo-noise + simulated low-frequency lecture hall speech (300Hz + 1.1kHz)
  let seed = 1337;
  for (let i = 0; i < totalSamples; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    const speech =
      0.12 * Math.sin((2 * Math.PI * 340 * i) / sampleRate) +
      0.08 * Math.sin((2 * Math.PI * 1120 * i) / sampleRate);
    buf[i] = Math.max(-0.98, Math.min(0.98, buf[i] + speech + noiseAmplitude * white));
  }

  return buf;
}

function float32ToInt16Base64(samples: Float32Array): string {
  const bytes = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    bytes.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  return bytes.toString('base64');
}

test('Goertzel ultrasonic decoder recovers 18.2-19.6 kHz token at 48kHz & 44.1kHz amid room noise', () => {
  const digits = [3, 7, 1, 0, 5, 2];

  for (const rate of [48000, 44100]) {
    const pcm = synthesizeUltrasonicBuffer({
      digits,
      sampleRate: rate,
      leadingSilenceMs: rate === 48000 ? 143 : 211,
      noiseAmplitude: 0.05,
    });
    const b64 = float32ToInt16Base64(pcm);
    const decodedFloat = decodePcmBase64ToFloat32(b64);
    const result = decodeUltrasonicPacket(decodedFloat, rate);

    assert.ok(result, `Expected decode at ${rate} Hz`);
    assert.equal(result.code, '371052');
    assert.ok(result.avgSnr > 2.0);
  }
});

test('Video-call low-pass filtered audio (>16 kHz stripped) fails ultrasonic decoding', () => {
  const digits = [6, 2, 4, 1, 7, 0];
  const filteredPcm = synthesizeUltrasonicBuffer({
    digits,
    sampleRate: 48000,
    stripUltrasonic: true,
    noiseAmplitude: 0.06,
  });
  const result = decodeUltrasonicPacket(filteredPcm, 48000);
  assert.equal(result, null);
});
