import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ULTRASONIC_FREQS,
  computeUltrasonicCrc6,
  decodePcmBase64ToFloat32,
  decodeUltrasonicPacket,
} from '../src/services/ultrasonicDecoder.ts';

function synthesizeContinuousUltrasonicBuffer({
  digits,
  sampleRate = 48000,
  leadingSilenceMs = 175,
  noiseAmplitude = 0.015,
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
  const syncMs = 70;
  const symbolMs = 65;
  const fadeMs = 45;
  const trailingMs = 180;

  const sequence = [
    { freq: ULTRASONIC_FREQS[7], durMs: syncMs },
    { freq: ULTRASONIC_FREQS[0], durMs: syncMs },
    ...fullDigits.map((d) => ({ freq: ULTRASONIC_FREQS[d], durMs: symbolMs })),
  ];

  const activeMs = sequence.reduce((acc, s) => acc + s.durMs, 0);
  const totalMs = leadingSilenceMs + activeMs + trailingMs;
  const totalSamples = Math.floor((sampleRate * totalMs) / 1000);
  const buf = new Float32Array(totalSamples);

  const startSample = Math.floor((sampleRate * leadingSilenceMs) / 1000);
  const activeSamples = Math.floor((sampleRate * activeMs) / 1000);
  const fadeSamples = Math.floor((sampleRate * fadeMs) / 1000);

  let phase = 0;
  let seqIdx = 0;
  let seqElapsedSamples = 0;
  let seqTargetSamples = Math.floor((sampleRate * sequence[0].durMs) / 1000);

  for (let i = 0; i < activeSamples && startSample + i < totalSamples; i += 1) {
    while (seqElapsedSamples >= seqTargetSamples && seqIdx < sequence.length - 1) {
      seqElapsedSamples = 0;
      seqIdx += 1;
      seqTargetSamples = Math.floor((sampleRate * sequence[seqIdx].durMs) / 1000);
    }

    const freq = sequence[seqIdx].freq;
    let env = 0.08;
    if (i < fadeSamples) env *= i / fadeSamples;
    else if (activeSamples - 1 - i < fadeSamples) env *= (activeSamples - 1 - i) / fadeSamples;

    if (!stripUltrasonic || freq <= 16000) {
      phase += (2 * Math.PI * freq) / sampleRate;
      buf[startSample + i] += env * Math.sin(phase);
    }
    seqElapsedSamples += 1;
  }

  let seed = 1337;
  for (let i = 0; i < totalSamples; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    const speech =
      0.08 * Math.sin((2 * Math.PI * 340 * i) / sampleRate) +
      0.05 * Math.sin((2 * Math.PI * 1120 * i) / sampleRate);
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

test('Continuous-phase Goertzel decoder recovers 18.2-19.6 kHz token at 48kHz & 44.1kHz at quiet 0.08 gain', () => {
  const digits = [3, 7, 1, 0, 5, 2];

  for (const rate of [48000, 44100]) {
    const pcm = synthesizeContinuousUltrasonicBuffer({
      digits,
      sampleRate: rate,
      leadingSilenceMs: rate === 48000 ? 143 : 211,
      noiseAmplitude: 0.015,
    });
    const b64 = float32ToInt16Base64(pcm);
    const decodedFloat = decodePcmBase64ToFloat32(b64);
    const result = decodeUltrasonicPacket(decodedFloat, rate);

    assert.ok(result, `Expected decode at ${rate} Hz`);
    assert.equal(result.code, '371052');
    assert.ok(result.avgSnr > 1.8);
  }
});

test('Video-call low-pass filtered audio (>16 kHz stripped) fails ultrasonic decoding', () => {
  const digits = [6, 2, 4, 1, 7, 0];
  const filteredPcm = synthesizeContinuousUltrasonicBuffer({
    digits,
    sampleRate: 48000,
    stripUltrasonic: true,
    noiseAmplitude: 0.02,
  });
  const result = decodeUltrasonicPacket(filteredPcm, 48000);
  assert.equal(result, null);
});
