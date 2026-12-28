'use client';

import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Camera, CheckCircle2, Clock, Volume2, XCircle } from 'lucide-react';
import { API_BASE_URL, getStoredToken } from '@/lib/api';
import { UltrasonicBeaconPlayer, UltrasonicPayload } from '@/lib/ultrasonicBeacon';

export interface ActiveSessionMeta {
  id: string;
  sessionPublicCode: string;
  subjectCode: string;
  subjectName: string;
  batchCode: string;
  batchName: string;
  classroomCode?: string | null;
  classroomName?: string | null;
  durationSeconds: number;
  remainingSeconds: number;
  status: string;
}

/**
 * Minimal Teacher Live QR Display:
 * - Shows ONLY class info, active session countdown timer, and a live 1-second
 *   rotating QR credential (`pwatt://q/<code_>.<slot>.<mac>`) valid for <= 1.8s.
 * - Renders synchronously onto a persistent HTML5 <canvas> for zero-flicker transitions.
 */
export function LiveQrProjector({
  session,
  qrPayload,
  initialUltrasonic = null,
  onEndSession,
  onSessionEnded,
  onReviewPhotos,
  onClose,
}: {
  session: ActiveSessionMeta;
  qrPayload: string;
  initialUltrasonic?: UltrasonicPayload | null;
  onEndSession: (sessionId: string) => Promise<void>;
  onSessionEnded?: () => void;
  onReviewPhotos?: (session: ActiveSessionMeta) => void;
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const beaconRef = useRef<UltrasonicBeaconPlayer | null>(null);
  const [activePayload, setActivePayload] = useState<string>(qrPayload);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(session.remainingSeconds);
  const [status, setStatus] = useState<string>(session.status);
  const [audioStatus, setAudioStatus] = useState<'running' | 'suspended' | 'unsupported'>('running');

  const isEnded = status !== 'active' || remainingSeconds <= 0;

  // Render live QR directly onto <canvas> on every 1-second payload rotation
  useEffect(() => {
    if (isEnded || !activePayload || !canvasRef.current) return;
    QRCode.toCanvas(canvasRef.current, activePayload, {
      width: 320,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0F172A', light: '#FFFFFF' },
    }).catch(() => null);
  }, [activePayload, isEnded]);

  // Transmit rotating 18.2–19.6 kHz near-ultrasonic beacon while session is active
  useEffect(() => {
    if (isEnded) {
      beaconRef.current?.stop();
      beaconRef.current = null;
      return;
    }
    const player = new UltrasonicBeaconPlayer();
    beaconRef.current = player;
    if (initialUltrasonic) {
      player.setPayload(initialUltrasonic);
    }
    player.start().then((st) => setAudioStatus(st));
    return () => {
      player.stop();
      if (beaconRef.current === player) {
        beaconRef.current = null;
      }
    };
  }, [isEnded]);

  useEffect(() => {
    if (initialUltrasonic && beaconRef.current) {
      beaconRef.current.setPayload(initialUltrasonic);
    }
  }, [initialUltrasonic]);

  // Local 1s countdown fallback so timer stays smooth
  useEffect(() => {
    if (status !== 'active') return;
    const timer = setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          setStatus('ended');
          onSessionEnded?.();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [status, onSessionEnded]);

  // Subscribe to Server-Sent Events via Authorization header (never leak JWT in URL query string)
  useEffect(() => {
    const token = getStoredToken();
    if (!token) return;

    const controller = new AbortController();
    const url = `${API_BASE_URL}/api/v1/sessions/${encodeURIComponent(
      session.sessionPublicCode
    )}/qr-stream`;

    (async () => {
      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const events = buffer.split('\n\n');
          buffer = events.pop() || '';
          for (const rawEvent of events) {
            const dataLine = rawEvent
              .split('\n')
              .find((l) => l.startsWith('data:'));
            if (!dataLine) continue;
            try {
              const data = JSON.parse(dataLine.slice(5).trim());
              setRemainingSeconds(data.remainingSeconds);
              setStatus(data.status);
              if (data.qrPayload) {
                setActivePayload(data.qrPayload);
              }
              if (data.ultrasonic && beaconRef.current) {
                beaconRef.current.setPayload(data.ultrasonic);
              }
              if (data.status !== 'active' || data.remainingSeconds <= 0) {
                setStatus('ended');
                onSessionEnded?.();
                controller.abort();
                return;
              }
            } catch {
              // Ignore malformed SSE tick
            }
          }
        }
      } catch {
        // Ignore abort / transient stream disconnect (local timer fallback keeps UI smooth)
      }
    })();

    return () => controller.abort();
  }, [session.sessionPublicCode, onSessionEnded]);

  const mins = Math.floor(remainingSeconds / 60);
  const secs = remainingSeconds % 60;
  const formattedTimer = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-6">
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xl">
        {/* Minimal Class Info Header */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="rounded-md bg-slate-900 px-3 py-1 text-xs font-semibold text-white">
            {session.subjectCode}
          </span>
          <span className="rounded-md bg-blue-700 px-3 py-1 text-xs font-semibold text-white">
            {session.batchCode}
          </span>
          {session.classroomCode && (
            <span className="rounded-md bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
              Room {session.classroomCode}
            </span>
          )}
        </div>

        <h2 className="mt-4 text-2xl font-bold tracking-tight text-slate-900">
          {session.subjectName}
        </h2>

        {/* Live Sub-2s Rotating QR Canvas or Attendance Ended State */}
        <div className="mt-6 flex justify-center">
          {isEnded ? (
            <div className="flex h-80 w-80 flex-col items-center justify-center rounded-2xl border-2 border-slate-200 bg-slate-50 px-6">
              <CheckCircle2 className="h-12 w-12 text-slate-700" />
              <p className="mt-4 text-lg font-bold text-slate-900">Attendance Ended</p>
              <p className="mt-1 text-xs text-slate-500">
                The attendance window for this session has closed.
              </p>
            </div>
          ) : (
            <div className="rounded-2xl border-2 border-slate-200 bg-white p-3">
              <canvas ref={canvasRef} className="h-80 w-80 select-none" />
            </div>
          )}
        </div>

        {/* Countdown Timer & Compact Audio Beacon Indicator */}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <div
            className={`flex items-center gap-2 rounded-xl px-6 py-3 text-white ${
              isEnded ? 'bg-slate-700' : 'bg-slate-900'
            }`}
          >
            <Clock className="h-5 w-5 text-blue-400" />
            <span className="font-mono text-2xl font-bold tabular-nums">
              {isEnded ? 'ATTENDANCE ENDED' : formattedTimer}
            </span>
          </div>
          {!isEnded && audioStatus === 'suspended' && (
            <button
              type="button"
              onClick={() => beaconRef.current?.start().then((st) => setAudioStatus(st))}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-3 text-xs font-semibold text-white hover:bg-amber-700"
            >
              <Volume2 className="h-4 w-4" />
              Enable Audio Beacon
            </button>
          )}
          {!isEnded && audioStatus === 'running' && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">
              <Volume2 className="h-4 w-4" />
              Ultrasonic ON
            </span>
          )}
        </div>

        <div className="mt-8 flex items-center justify-center gap-3">
          {!isEnded && (
            <button
              type="button"
              onClick={() => onEndSession(session.id)}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700"
            >
              <XCircle className="h-4 w-4" />
              End Session
            </button>
          )}
          {isEnded && onReviewPhotos && (
            <button
              type="button"
              onClick={() => onReviewPhotos(session)}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
            >
              <Camera className="h-4 w-4" />
              Review Student Photos
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100"
          >
            Close View
          </button>
        </div>
      </div>
    </div>
  );
}
