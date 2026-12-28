/**
 * @fileoverview Web Audio API Near-Ultrasonic Acoustic Beacon (18.2–19.6 kHz).
 *
 * Modulates a rotating 8-symbol FSK packet (6 HMAC data digits + 2 CRC6 digits)
 * using tones [18200, 18400, 18600, 18800, 19000, 19200, 19400, 19600] Hz.
 * Smooth 6ms linear fade envelopes prevent audible speaker clicks while keeping
 * steady center energy for mobile Goertzel decoding.
 */

export interface UltrasonicPayload {
  packetDigits: number[];
  freqs: number[];
  slot: number;
  slotMs: number;
}

const PREAMBLE_MS = 90;
const SYMBOL_MS = 65;
const RAMP_MS = 6;
const GUARD_MS = 90;

export class UltrasonicBeaconPlayer {
  private ctx: AudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private latestPayload: UltrasonicPayload | null = null;
  private running = false;

  setPayload(payload: UltrasonicPayload | null) {
    this.latestPayload = payload;
  }

  async start(): Promise<'running' | 'suspended' | 'unsupported'> {
    if (typeof window === 'undefined') return 'unsupported';
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return 'unsupported';

    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        return 'suspended';
      }
    }
    if (this.ctx.state !== 'running') {
      return 'suspended';
    }

    if (!this.running) {
      this.running = true;
      this.schedulePacket();
      const cycleMs = PREAMBLE_MS + 8 * SYMBOL_MS + GUARD_MS;
      this.timer = setInterval(() => this.schedulePacket(), cycleMs);
    }
    return 'running';
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => null);
      this.ctx = null;
    }
  }

  private scheduleTone(freqHz: number, startTime: number, durationSec: number, peakGain: number) {
    if (!this.ctx) return;
    // Do not attempt frequencies at or above hardware Nyquist
    if (freqHz >= this.ctx.sampleRate / 2 - 200) return;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freqHz, startTime);

    const rampSec = Math.min(RAMP_MS / 1000, durationSec / 3);
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + rampSec);
    gain.gain.setValueAtTime(peakGain, startTime + durationSec - rampSec);
    gain.gain.linearRampToValueAtTime(0.0001, startTime + durationSec);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.005);
  }

  private schedulePacket() {
    if (!this.ctx || !this.running || !this.latestPayload || this.ctx.state !== 'running') {
      return;
    }
    const { packetDigits, freqs } = this.latestPayload;
    if (!Array.isArray(packetDigits) || packetDigits.length !== 8 || freqs.length < 8) {
      return;
    }

    let t = this.ctx.currentTime + 0.02;
    const preambleSec = PREAMBLE_MS / 1000;
    const symbolSec = SYMBOL_MS / 1000;

    // Dual-tone sync preamble (18.2 kHz + 19.6 kHz simultaneously)
    this.scheduleTone(freqs[0], t, preambleSec, 0.22);
    this.scheduleTone(freqs[7], t, preambleSec, 0.22);
    t += preambleSec;

    // 8 FSK data + CRC6 symbols
    for (let i = 0; i < packetDigits.length; i += 1) {
      const freq = freqs[packetDigits[i]] ?? freqs[0];
      this.scheduleTone(freq, t, symbolSec, 0.36);
      t += symbolSec;
    }
  }
}
