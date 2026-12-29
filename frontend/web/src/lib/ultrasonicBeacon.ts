/**
 * @fileoverview Continuous-Phase Near-Ultrasonic Acoustic Beacon (18.2–19.6 kHz).
 *
 * Uses a SINGLE continuous-phase oscillator (CPFSK) with gentle 45ms packet fades
 * and low speaker gain (0.08) so there is:
 * - Zero inter-symbol amplitude modulation (eliminates audible "beat / ticking" thumps)
 * - Zero dual-tone speaker intermodulation distortion
 * - Complete blockage by Zoom / Meet / WhatsApp voice codecs (>16 kHz filtered out)
 *
 * Packet structure (~780 ms cycle):
 * - Sync1 (70 ms): 19,600 Hz (with 45ms smooth fade-in)
 * - Sync2 (70 ms): 18,200 Hz
 * - 8 Symbols (65 ms each): [d0..d5, c0, c1] using smooth 5ms phase-continuous frequency glides
 * - Tail fade-out (45 ms) + 120 ms quiet guard
 */

export interface UltrasonicPayload {
  packetDigits: number[];
  freqs: number[];
  slot: number;
  slotMs: number;
}

const SYNC_MS = 70;
const SYMBOL_MS = 65;
const GLIDE_MS = 5;
const FADE_MS = 45;
const GUARD_MS = 120;
const PEAK_GAIN = 0.08;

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
      const cycleMs = 2 * SYNC_MS + 8 * SYMBOL_MS + GUARD_MS;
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

  private schedulePacket() {
    if (!this.ctx || !this.running || !this.latestPayload || this.ctx.state !== 'running') {
      return;
    }
    const { packetDigits, freqs } = this.latestPayload;
    if (!Array.isArray(packetDigits) || packetDigits.length !== 8 || freqs.length < 8) {
      return;
    }

    // Abort if hardware Nyquist cannot cleanly reproduce 19.6 kHz
    const nyquist = this.ctx.sampleRate / 2;
    if (freqs[7] >= nyquist - 200) {
      return;
    }

    const t0 = this.ctx.currentTime + 0.02;
    const syncSec = SYNC_MS / 1000;
    const symbolSec = SYMBOL_MS / 1000;
    const glideSec = GLIDE_MS / 1000;
    const fadeSec = FADE_MS / 1000;
    const totalSec = 2 * syncSec + packetDigits.length * symbolSec;

    // Single phase-continuous oscillator avoids amplitude-envelope clicks/beats between tones
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';

    // Gentle cosine-like envelope across the entire packet
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(PEAK_GAIN, t0 + fadeSec);
    gain.gain.setValueAtTime(PEAK_GAIN, t0 + totalSec - fadeSec);
    gain.gain.linearRampToValueAtTime(0.0001, t0 + totalSec);

    // Sequence: Sync1 (19.6 kHz) -> Sync2 (18.2 kHz) -> 8 data+CRC6 symbols
    const sequence = [
      { freq: freqs[7], dur: syncSec },
      { freq: freqs[0], dur: syncSec },
      ...packetDigits.map((d) => ({ freq: freqs[d] ?? freqs[0], dur: symbolSec })),
    ];

    let cursor = t0;
    osc.frequency.setValueAtTime(sequence[0].freq, cursor);
    cursor += sequence[0].dur;

    for (let i = 1; i < sequence.length; i += 1) {
      const next = sequence[i];
      osc.frequency.setValueAtTime(sequence[i - 1].freq, Math.max(t0, cursor - glideSec));
      osc.frequency.linearRampToValueAtTime(next.freq, cursor + glideSec);
      cursor += next.dur;
    }

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t0);
    osc.stop(t0 + totalSec + 0.01);
  }
}
