'use client';

import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Clock, KeyRound, XCircle } from 'lucide-react';
import { API_BASE_URL, getStoredToken } from '@/lib/api';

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
 * Minimal, distraction-free Teacher Live QR Display:
 * - Shows ONLY class info, active session countdown timer, and the Stable-QR image.
 * - Because `qrPayload` is an immutable session URI (`pwatt://session/<code_>`),
 *   the QR image pixels never flicker or change while the backend rotates the
 *   cryptographic challenge key every few seconds in Redis.
 */
export function LiveQrProjector({
  session,
  qrPayload,
  onEndSession,
  onClose,
}: {
  session: ActiveSessionMeta;
  qrPayload: string;
  onEndSession: (sessionId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [remainingSeconds, setRemainingSeconds] = useState<number>(session.remainingSeconds);
  const [status, setStatus] = useState<string>(session.status);
  const [keyEpoch, setKeyEpoch] = useState<number | null>(null);
  const [secondsUntilRotation, setSecondsUntilRotation] = useState<number>(0);

  // Render QR image ONCE from the immutable `qrPayload` so the actual QR image never shifts
  useEffect(() => {
    QRCode.toDataURL(qrPayload, {
      width: 340,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0F172A', light: '#FFFFFF' },
    }).then(setQrDataUrl);
  }, [qrPayload]);

  // Subscribe to Server-Sent Events for live countdown & key rotation epoch heartbeat
  useEffect(() => {
    const token = getStoredToken();
    if (!token) return;

    const url = `${API_BASE_URL}/api/v1/sessions/${encodeURIComponent(
      session.sessionPublicCode
    )}/qr-stream?token=${encodeURIComponent(token)}`;
    const source = new EventSource(url);

    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        setRemainingSeconds(data.remainingSeconds);
        setStatus(data.status);
        setKeyEpoch(data.keyEpoch);
        setSecondsUntilRotation(data.secondsUntilRotation);
        if (data.status !== 'active') {
          source.close();
        }
      } catch {
        // Ignore malformed SSE tick
      }
    };

    return () => source.close();
  }, [session.sessionPublicCode]);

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

        {/* Immutable QR Image */}
        <div className="mt-6 flex justify-center">
          <div className="rounded-2xl border-2 border-slate-200 bg-white p-4">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt="Attendance Session QR Code"
                className="h-72 w-72 select-none"
              />
            ) : (
              <div className="flex h-72 w-72 items-center justify-center text-sm text-slate-400">
                Generating QR...
              </div>
            )}
          </div>
        </div>

        {/* Countdown Timer & Rotating Key Indicator */}
        <div className="mt-6 flex items-center justify-center gap-6">
          <div className="flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-white">
            <Clock className="h-5 w-5 text-blue-400" />
            <span className="font-mono text-2xl font-bold tabular-nums">
              {status === 'active' ? formattedTimer : 'ENDED'}
            </span>
          </div>

          {status === 'active' && keyEpoch !== null && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs font-medium text-slate-700">
              <KeyRound className="h-4 w-4 text-blue-700" />
              <span>
                Key rotates in <strong className="tabular-nums">{secondsUntilRotation}s</strong>
              </span>
            </div>
          )}
        </div>

        <div className="mt-8 flex items-center justify-center gap-3">
          {status === 'active' && (
            <button
              type="button"
              onClick={() => onEndSession(session.id)}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700"
            >
              <XCircle className="h-4 w-4" />
              End Session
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
