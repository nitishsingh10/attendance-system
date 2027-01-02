'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Calendar,
  CalendarClock,
  Check,
  ClipboardCheck,
  Eye,
  Play,
  QrCode,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { AppShell } from '@/components/AppShell';
import { LiveQrProjector, ActiveSessionMeta } from '@/components/LiveQrProjector';
import { AttendanceStatusPill } from '@/components/AttendanceStatusPill';
import { UltrasonicPayload } from '@/lib/ultrasonicBeacon';
import { AnnouncementBanner, CampusAnnouncement } from '@/components/AnnouncementBanner';

interface TeacherSubject {
  id: string;
  batchId: string;
  batchCode: string;
  batchName: string;
  subjectCode: string;
  subjectName: string;
}

interface Classroom {
  id: string;
  code: string;
  name: string;
  mlProfileReady: boolean;
  referencePhotoCount: number;
}

interface CalendarEvent {
  id: string;
  summary: string;
  location: string | null;
  startTime: string;
  endTime: string;
  batchSubjectId: string | null;
  classroomId: string | null;
}

interface AdminScheduledClass {
  id: string;
  batchSubjectId: string;
  batchCode: string;
  batchName: string;
  subjectCode: string;
  subjectName: string;
  classroomId: string | null;
  classroomCode: string | null;
  classroomName: string | null;
  title: string | null;
  notes: string | null;
  startTime: string;
  endTime: string;
  status: 'scheduled' | 'rescheduled' | 'cancelled';
}

interface TeacherSession {
  id: string;
  sessionPublicCode: string;
  status: string;
  durationSeconds: number;
  startedAt: string;
  expiresAt: string;
  subjectCode: string;
  subjectName: string;
  batchCode: string;
  classroomCode: string | null;
}

interface ReviewRecord {
  id: string;
  sessionId: string;
  studentName: string;
  studentEmail: string;
  rollNumber: string;
  subjectCode: string;
  batchCode: string;
  status: string;
  submissionMethod: string;
  qrValid: boolean;
  deviceSignatureValid: boolean;
  faceMatched: boolean | null;
  faceConfidence: number | null;
  environmentMatched: boolean | null;
  environmentConfidence: number | null;
  livenessPassed: boolean | null;
  livenessScore: number | null;
  livenessChallengeType: string | null;
  riskLevel: string;
  riskFlags: string[];
  hasEvidencePhoto?: boolean;
  reviewNotes: string | null;
  submittedAt: string;
}

interface RosterStudent {
  studentId: string;
  fullName: string;
  email: string;
  rollNumber: string;
  alternativeVerificationMode: boolean;
  attendance: {
    id: string;
    status: string;
    submissionMethod: string;
    hasEvidencePhoto?: boolean;
  } | null;
}

interface GalleryItem {
  recordId: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  rollNumber: string;
  status: string;
  submissionMethod: string;
  faceConfidence: number | null;
  environmentConfidence: number | null;
  livenessScore: number | null;
  riskLevel: string;
  riskFlags: string[];
  submittedAt: string;
  dataUrl: string | null;
}

export default function TeacherDashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  const [tab, setTab] = useState<'sessions' | 'calendar' | 'review'>('sessions');
  const [subjects, setSubjects] = useState<TeacherSubject[]>([]);
  const [classrooms, setClassrooms] = useState<Classroom[]>([]);
  const [sessions, setSessions] = useState<TeacherSession[]>([]);
  const [scheduledClasses, setScheduledClasses] = useState<AdminScheduledClass[]>([]);
  const [announcements, setAnnouncements] = useState<CampusAnnouncement[]>([]);
  const [calendarConnected, setCalendarConnected] = useState(false);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const [reviewRecords, setReviewRecords] = useState<ReviewRecord[]>([]);
  const [reviewFilter, setReviewFilter] = useState<'flagged' | 'pending' | 'all'>('flagged');

  // Session form state
  const [selectedBatchSubjectId, setSelectedBatchSubjectId] = useState('');
  const [selectedClassroomId, setSelectedClassroomId] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(3);

  // Active QR projector modal
  const [projectorData, setProjectorData] = useState<{
    session: ActiveSessionMeta;
    qrPayload: string;
    ultrasonic?: UltrasonicPayload | null;
  } | null>(null);

  // Roster modal for alternative/manual fallback attendance
  const [rosterModalSessionId, setRosterModalSessionId] = useState<string | null>(null);
  const [roster, setRoster] = useState<RosterStudent[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Evidence photo modal for faculty manual review
  const [evidenceModal, setEvidenceModal] = useState<{
    recordId: string;
    studentLabel: string;
    dataUrl: string;
    expiresAt: string;
  } | null>(null);
  const [loadingEvidence, setLoadingEvidence] = useState(false);

  // Full session photo review gallery modal (all students who tried to mark attendance)
  const [galleryModal, setGalleryModal] = useState<{
    sessionId: string;
    title: string;
    items: GalleryItem[];
    page: number;
    totalPages: number;
    total: number;
  } | null>(null);
  const [loadingGallery, setLoadingGallery] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [subRes, roomRes, sessRes, calRes, schedRes, annRes] = await Promise.all([
        apiFetch<{ subjects: TeacherSubject[] }>('/api/v1/teacher/subjects'),
        apiFetch<{ classrooms: Classroom[] }>('/api/v1/teacher/classrooms'),
        apiFetch<{ sessions: TeacherSession[] }>('/api/v1/teacher/sessions'),
        apiFetch<{ calendarConnected: boolean; events: CalendarEvent[] }>(
          '/api/v1/teacher/calendar/events'
        ),
        apiFetch<{ schedules: AdminScheduledClass[] }>('/api/v1/teacher/schedules'),
        apiFetch<{ announcements: CampusAnnouncement[] }>('/api/v1/teacher/announcements'),
      ]);
      setSubjects(subRes.subjects);
      setClassrooms(roomRes.classrooms);
      setSessions(sessRes.sessions);
      setCalendarConnected(calRes.calendarConnected);
      setCalendarEvents(calRes.events);
      setScheduledClasses(schedRes.schedules || []);
      setAnnouncements(annRes.announcements || []);
      if (subRes.subjects[0] && !selectedBatchSubjectId) {
        setSelectedBatchSubjectId(subRes.subjects[0].id);
      }
      if (roomRes.classrooms[0] && !selectedClassroomId) {
        setSelectedClassroomId(roomRes.classrooms[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load teacher data');
    }
  }, [selectedBatchSubjectId, selectedClassroomId]);

  const loadReviewQueue = useCallback(async (statusFilter: string) => {
    try {
      const res = await apiFetch<{ records: ReviewRecord[] }>(
        `/api/v1/teacher/review-queue?status=${statusFilter}`
      );
      setReviewRecords(res.records);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load review queue');
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/');
      return;
    }
    if (user.role !== 'teacher') {
      router.replace(user.role === 'admin' ? '/admin' : '/student');
      return;
    }
    loadAll();
  }, [user, loading, router, loadAll]);

  useEffect(() => {
    if (user?.role === 'teacher' && tab === 'review') {
      loadReviewQueue(reviewFilter);
    }
  }, [user, tab, reviewFilter, loadReviewQueue]);

  // Keep session statuses synchronized in real time when timers expire
  useEffect(() => {
    const hasActive = sessions.some((s) => s.status === 'active');
    if (!hasActive) return;
    const interval = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (sessions.some((s) => s.status === 'active' && new Date(s.expiresAt).getTime() <= current)) {
        loadAll();
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [sessions, loadAll]);

  const startSession = async ({
    batchSubjectId,
    classroomId,
    calendarEventId,
  }: {
    batchSubjectId: string;
    classroomId?: string | null;
    calendarEventId?: string | null;
  }) => {
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{
        session: ActiveSessionMeta;
        qrPayload: string;
        ultrasonic?: UltrasonicPayload | null;
      }>(
        '/api/v1/sessions',
        {
          method: 'POST',
          body: JSON.stringify({
            batchSubjectId,
            classroomId: classroomId || null,
            calendarEventId: calendarEventId || null,
            durationSeconds: durationMinutes * 60,
          }),
        }
      );
      setProjectorData({
        session: { ...res.session, remainingSeconds: res.session.durationSeconds },
        qrPayload: res.qrPayload,
        ultrasonic: res.ultrasonic || null,
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start session');
    } finally {
      setBusy(false);
    }
  };

  const openExistingQr = async (sessionPublicCode: string) => {
    setError(null);
    try {
      const res = await apiFetch<{
        session: ActiveSessionMeta;
        qrPayload: string;
        ultrasonic?: UltrasonicPayload | null;
      }>(
        `/api/v1/sessions/${encodeURIComponent(sessionPublicCode)}/qr-state`
      );
      setProjectorData({
        session: res.session,
        qrPayload: res.qrPayload,
        ultrasonic: res.ultrasonic || null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load QR state');
    }
  };

  const endSession = async (sessionId: string) => {
    const activeMeta = projectorData?.session;
    try {
      await apiFetch(`/api/v1/sessions/${sessionId}/end`, { method: 'POST' });
      setProjectorData(null);
      await loadAll();
      if (activeMeta) {
        await openSessionGallery({
          id: activeMeta.id,
          subjectCode: activeMeta.subjectCode,
          batchCode: activeMeta.batchCode,
        } as TeacherSession);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to end session');
    }
  };

  const syncGoogleCalendar = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ syncedCount: number; events: CalendarEvent[] }>(
        '/api/v1/teacher/calendar/sync',
        { method: 'POST' }
      );
      setCalendarEvents(res.events);
      setNotice(`Synced ${res.syncedCount} events from your Google Calendar.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Calendar sync failed');
    } finally {
      setBusy(false);
    }
  };

  const connectGoogleCalendarOAuth = async () => {
    try {
      const redirectUri = `${window.location.origin}/auth/callback`;
      const res = await apiFetch<{ url: string }>(
        `/api/v1/auth/google/url?includeCalendar=true&roleHint=teacher&redirectUri=${encodeURIComponent(redirectUri)}`
      );
      window.location.href = res.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Calendar authorization');
    }
  };

  const linkCalendarEvent = async (
    eventId: string,
    batchSubjectId: string | null,
    classroomId: string | null
  ) => {
    try {
      await apiFetch(`/api/v1/teacher/calendar/events/${eventId}/link`, {
        method: 'PATCH',
        body: JSON.stringify({ batchSubjectId, classroomId }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link event');
    }
  };

  const reviewDecision = async (recordId: string, decision: 'approved' | 'rejected') => {
    try {
      await apiFetch(`/api/v1/teacher/attendance/${recordId}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      if (evidenceModal?.recordId === recordId) setEvidenceModal(null);
      if (galleryModal) {
        setGalleryModal((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((item) =>
                  item.recordId === recordId ? { ...item, status: decision } : item
                ),
              }
            : null
        );
      }
      await loadReviewQueue(reviewFilter);
      if (rosterModalSessionId) await openRosterModal(rosterModalSessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review update failed');
    }
  };

  const openSessionGallery = async (s: { id: string; subjectCode: string; batchCode: string }, page = 1) => {
    setError(null);
    setLoadingGallery(true);
    setGalleryModal({
      sessionId: s.id,
      title: `${s.subjectCode} — ${s.batchCode}`,
      items: [],
      page,
      totalPages: 1,
      total: 0,
    });
    try {
      const res = await apiFetch<{
        items: GalleryItem[];
        pagination?: { page: number; totalPages: number; total: number };
      }>(`/api/v1/teacher/sessions/${s.id}/evidence-gallery?page=${page}&limit=20`);
      setGalleryModal({
        sessionId: s.id,
        title: `${s.subjectCode} — ${s.batchCode}`,
        items: res.items,
        page: res.pagination?.page ?? page,
        totalPages: res.pagination?.totalPages ?? 1,
        total: res.pagination?.total ?? res.items.length,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load session photos');
      setGalleryModal(null);
    } finally {
      setLoadingGallery(false);
    }
  };

  const openEvidencePhoto = async (recordId: string, studentLabel: string) => {
    setError(null);
    setLoadingEvidence(true);
    try {
      const res = await apiFetch<{ dataUrl: string; expiresAt: string }>(
        `/api/v1/teacher/attendance/${recordId}/evidence`
      );
      setEvidenceModal({
        recordId,
        studentLabel,
        dataUrl: res.dataUrl,
        expiresAt: res.expiresAt,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load student verification photo');
    } finally {
      setLoadingEvidence(false);
    }
  };

  const openRosterModal = async (sessionId: string) => {
    setRosterModalSessionId(sessionId);
    try {
      const res = await apiFetch<{ roster: RosterStudent[] }>(
        `/api/v1/teacher/sessions/${sessionId}/roster`
      );
      setRoster(res.roster);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load session roster');
    }
  };

  const markManualAttendance = async (studentId: string, status: 'approved' | 'rejected') => {
    if (!rosterModalSessionId) return;
    const reason =
      status === 'approved' ? 'Marked present by faculty' : 'Marked absent by faculty';
    try {
      await apiFetch(`/api/v1/teacher/sessions/${rosterModalSessionId}/manual-attendance`, {
        method: 'POST',
        body: JSON.stringify({ studentId, status, reason }),
      });
      await openRosterModal(rosterModalSessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual attendance failed');
    }
  };

  return (
    <AppShell
      title="Faculty Attendance Workspace"
      subtitle="Activate dynamic QR sessions, sync Google Calendar, and review flagged verifications"
    >
      {/* Navigation Tabs */}
      <div className="mb-6 flex flex-wrap gap-2 border-b border-slate-200 pb-4">
        <button
          type="button"
          onClick={() => setTab('sessions')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold ${
            tab === 'sessions'
              ? 'bg-slate-900 text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          <QrCode className="h-4 w-4" />
          Sessions &amp; Live QR
        </button>
        <button
          type="button"
          onClick={() => setTab('calendar')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold ${
            tab === 'calendar'
              ? 'bg-slate-900 text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Calendar className="h-4 w-4" />
          Google Calendar
        </button>
        <button
          type="button"
          onClick={() => setTab('review')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold ${
            tab === 'review'
              ? 'bg-slate-900 text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          <ClipboardCheck className="h-4 w-4" />
          Review Queue
        </button>
      </div>

      {error && (
        <div className="mb-5 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-5 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-700">
          {notice}
        </div>
      )}

      <AnnouncementBanner announcements={announcements} />

      {/* TAB 1: Sessions & Live QR */}
      {tab === 'sessions' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-bold text-slate-900">Start New Attendance Session</h2>
            {subjects.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">
                No subjects have been assigned to you yet. Ask the Administrator to assign your
                subjects and batches.
              </p>
            ) : (
              <div className="mt-4 grid gap-4 md:grid-cols-4">
                <div className="md:col-span-2">
                  <label className="block text-xs font-semibold uppercase text-slate-600">
                    Subject &amp; Batch
                  </label>
                  <select
                    value={selectedBatchSubjectId}
                    onChange={(e) => setSelectedBatchSubjectId(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm"
                  >
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.subjectCode} — {s.subjectName} ({s.batchCode})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-600">
                    Classroom
                  </label>
                  <select
                    value={selectedClassroomId}
                    onChange={(e) => setSelectedClassroomId(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm"
                  >
                    <option value="">No Classroom Selected</option>
                    {classrooms.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} — {c.name} {c.mlProfileReady ? '(Env Ready)' : '(No Ref)'}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase text-slate-600">
                    Timer (Minutes)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Number(e.target.value) || 3)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm"
                  />
                </div>
              </div>
            )}

            {subjects.length > 0 && (
              <button
                type="button"
                disabled={busy || !selectedBatchSubjectId}
                onClick={() =>
                  startSession({
                    batchSubjectId: selectedBatchSubjectId,
                    classroomId: selectedClassroomId || null,
                  })
                }
                className="mt-5 inline-flex items-center gap-2 rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                Activate Attendance &amp; Show QR
              </button>
            )}
          </div>

          {/* Admin-Scheduled Classes */}
          {scheduledClasses.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-5 w-5 text-blue-700" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Assigned Timetable ({scheduledClasses.length})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Classes scheduled by the Administrator. Launch a live QR session in one click.
                  </p>
                </div>
              </div>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {scheduledClasses.slice(0, 8).map((sc) => (
                  <div
                    key={sc.id}
                    className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 ${
                      sc.status === 'cancelled'
                        ? 'border-red-200 bg-red-50/40'
                        : 'border-slate-200 bg-slate-50/50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-blue-50 px-2 py-0.5 text-[10px] font-bold uppercase text-blue-700">
                          {sc.batchCode}
                        </span>
                        <span className="rounded bg-slate-200/70 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                          {sc.subjectCode}
                        </span>
                        {sc.status !== 'scheduled' && (
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                              sc.status === 'cancelled'
                                ? 'bg-red-100 text-red-700'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {sc.status}
                          </span>
                        )}
                      </div>
                      <p
                        className={`mt-1 truncate text-sm font-bold text-slate-900 ${
                          sc.status === 'cancelled' ? 'line-through opacity-60' : ''
                        }`}
                      >
                        {sc.title || sc.subjectName}
                      </p>
                      <p className="text-xs text-slate-600">
                        {new Date(sc.startTime).toLocaleDateString([], {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric',
                        })}{' '}
                        •{' '}
                        {new Date(sc.startTime).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}{' '}
                        –{' '}
                        {new Date(sc.endTime).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}{' '}
                        • {sc.classroomCode ? `Room ${sc.classroomCode}` : 'Room TBD'}
                      </p>
                    </div>
                    {sc.status !== 'cancelled' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          startSession({
                            batchSubjectId: sc.batchSubjectId,
                            classroomId: sc.classroomId || null,
                          })
                        }
                        className="shrink-0 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        Start QR
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Recent Sessions Table */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-bold text-slate-900">Recent Sessions</h2>
            {sessions.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No attendance sessions created yet.</p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2.5 pr-4">Class</th>
                      <th className="py-2.5 pr-4">Batch</th>
                      <th className="py-2.5 pr-4">Room</th>
                      <th className="py-2.5 pr-4">Started</th>
                      <th className="py-2.5 pr-4">Status</th>
                      <th className="py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sessions.map((s) => {
                      const isLive =
                        s.status === 'active' && new Date(s.expiresAt).getTime() > nowMs;
                      return (
                        <tr key={s.id}>
                          <td className="py-3 pr-4 font-medium text-slate-900">
                            {s.subjectCode} — {s.subjectName}
                          </td>
                          <td className="py-3 pr-4 text-slate-600">{s.batchCode}</td>
                          <td className="py-3 pr-4 text-slate-600">{s.classroomCode || '—'}</td>
                          <td className="py-3 pr-4 text-slate-500">
                            {new Date(s.startedAt).toLocaleString()}
                          </td>
                          <td className="py-3 pr-4">
                            <span
                              className={`rounded px-2 py-0.5 text-xs font-semibold uppercase ${
                                isLive
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {isLive ? 'active' : 'ended'}
                            </span>
                          </td>
                          <td className="py-3 text-right space-x-2">
                            {isLive ? (
                              <button
                                type="button"
                                onClick={() => openExistingQr(s.sessionPublicCode)}
                                className="rounded-lg bg-blue-700 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-800"
                              >
                                Show QR
                              </button>
                            ) : (
                              <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-500">
                                Attendance Ended
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => openSessionGallery(s)}
                              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Review Photos
                            </button>
                            <button
                              type="button"
                              onClick={() => openRosterModal(s.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                            >
                              <Users className="h-3.5 w-3.5" />
                              Roster
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Google Calendar Integration */}
      {tab === 'calendar' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Teacher Google Calendar</h2>
              <p className="text-xs text-slate-500">
                Fetch your live Google Calendar schedule, map events to subjects/classrooms, and
                start attendance directly.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {!calendarConnected && (
                <button
                  type="button"
                  onClick={connectGoogleCalendarOAuth}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  Authorize Google Calendar
                </button>
              )}
              <button
                type="button"
                disabled={busy || !calendarConnected}
                onClick={syncGoogleCalendar}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Sync Calendar Now
              </button>
            </div>
          </div>

          {calendarEvents.length === 0 ? (
            <p className="mt-6 text-sm text-slate-500">
              No calendar events synced yet. Authorize Google Calendar and click Sync Calendar Now.
            </p>
          ) : (
            <div className="mt-6 space-y-3">
              {calendarEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 p-4 md:flex-row md:items-center"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{ev.summary}</p>
                    <p className="text-xs text-slate-500">
                      {new Date(ev.startTime).toLocaleString()} —{' '}
                      {new Date(ev.endTime).toLocaleTimeString()}
                      {ev.location ? ` • ${ev.location}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={ev.batchSubjectId || ''}
                      onChange={(e) =>
                        linkCalendarEvent(ev.id, e.target.value || null, ev.classroomId)
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="">Link Subject &amp; Batch...</option>
                      {subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.subjectCode} ({s.batchCode})
                        </option>
                      ))}
                    </select>

                    <select
                      value={ev.classroomId || ''}
                      onChange={(e) =>
                        linkCalendarEvent(ev.id, ev.batchSubjectId, e.target.value || null)
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="">Link Classroom...</option>
                      {classrooms.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={!ev.batchSubjectId}
                      onClick={() =>
                        ev.batchSubjectId &&
                        startSession({
                          batchSubjectId: ev.batchSubjectId,
                          classroomId: ev.classroomId,
                          calendarEventId: ev.id,
                        })
                      }
                      className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-40"
                    >
                      Start Attendance
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Faculty Review Queue */}
      {tab === 'review' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Verification Review Queue</h2>
              <p className="text-xs text-slate-500">
                Independent signal breakdown: QR validity, Device signature, Face confidence,
                Classroom environment, and Liveness.
              </p>
            </div>
            <div className="flex gap-2">
              {(['flagged', 'pending', 'all'] as const).map((statusKey) => (
                <button
                  key={statusKey}
                  type="button"
                  onClick={() => setReviewFilter(statusKey)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold capitalize ${
                    reviewFilter === statusKey
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  {statusKey}
                </button>
              ))}
            </div>
          </div>

          {reviewRecords.length === 0 ? (
            <p className="mt-6 text-sm text-slate-500">No submissions matching this filter.</p>
          ) : (
            <div className="mt-5 space-y-3">
              {reviewRecords.map((rec) => (
                <div
                  key={rec.id}
                  className="rounded-xl border border-slate-200 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">
                        {rec.studentName} ({rec.rollNumber})
                      </p>
                      <p className="text-xs text-slate-500">
                        {rec.subjectCode} • {rec.batchCode} •{' '}
                        {new Date(rec.submittedAt).toLocaleString()}
                      </p>
                    </div>
                    <span
                      className={`rounded px-2.5 py-1 text-xs font-semibold uppercase ${
                        rec.status === 'approved'
                          ? 'bg-emerald-50 text-emerald-700'
                          : rec.status === 'flagged'
                            ? 'bg-amber-50 text-amber-700'
                            : rec.status === 'rejected'
                              ? 'bg-red-50 text-red-700'
                              : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {rec.status}
                    </span>
                  </div>

                  {/* Independent Signals */}
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
                    <div className="rounded-lg bg-slate-50 p-2">
                      <span className="text-slate-500">QR &amp; Device</span>
                      <p className="font-semibold text-slate-900">
                        {rec.qrValid && rec.deviceSignatureValid ? 'Verified' : 'Failed'}
                      </p>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-2">
                      <span className="text-slate-500">Face Match</span>
                      <p className="font-semibold text-slate-900">
                        {rec.faceConfidence !== null
                          ? `${(rec.faceConfidence * 100).toFixed(1)}%`
                          : 'N/A'}
                      </p>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-2">
                      <span className="text-slate-500">Classroom Env</span>
                      <p className="font-semibold text-slate-900">
                        {rec.environmentConfidence !== null
                          ? `${(rec.environmentConfidence * 100).toFixed(1)}%`
                          : 'No Ref'}
                      </p>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-2">
                      <span className="text-slate-500">Liveness</span>
                      <p className="font-semibold text-slate-900">
                        {rec.livenessScore !== null
                          ? `${(rec.livenessScore * 100).toFixed(1)}%`
                          : 'N/A'}
                      </p>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-2">
                      <span className="text-slate-500">Risk Level</span>
                      <p className="font-semibold uppercase text-slate-900">{rec.riskLevel}</p>
                    </div>
                  </div>

                  {rec.riskFlags.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {rec.riskFlags.map((flag) => (
                        <span
                          key={flag}
                          className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800"
                        >
                          {flag}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {rec.hasEvidencePhoto && (
                      <button
                        type="button"
                        disabled={loadingEvidence}
                        onClick={() =>
                          openEvidencePhoto(rec.id, `${rec.studentName} (${rec.rollNumber})`)
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        View Photo
                      </button>
                    )}
                    {(rec.status === 'flagged' || rec.status === 'pending') && (
                      <>
                        <button
                          type="button"
                          onClick={() => reviewDecision(rec.id, 'approved')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => reviewDecision(rec.id, 'rejected')}
                          className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                        >
                          <X className="h-3.5 w-3.5" />
                          Reject
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Minimal Live QR Projector Modal */}
      {projectorData && (
        <LiveQrProjector
          session={projectorData.session}
          qrPayload={projectorData.qrPayload}
          initialUltrasonic={projectorData.ultrasonic || null}
          onEndSession={endSession}
          onSessionEnded={loadAll}
          onReviewPhotos={(meta) => {
            setProjectorData(null);
            loadAll();
            openSessionGallery({
              id: meta.id,
              subjectCode: meta.subjectCode,
              batchCode: meta.batchCode,
            } as TeacherSession);
          }}
          onClose={() => {
            setProjectorData(null);
            loadAll();
          }}
        />
      )}

      {/* Session Roster & Alternative Manual Verification Modal */}
      {rosterModalSessionId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                Session Roster &amp; Alternative Verification
              </h3>
              <button
                type="button"
                onClick={() => setRosterModalSessionId(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 divide-y divide-slate-100">
              {roster.map((st) => {
                const rawStatus = st.attendance?.status;
                const badgeLabel =
                  rawStatus === 'approved'
                    ? 'PRESENT'
                    : rawStatus === 'rejected'
                      ? 'ABSENT'
                      : rawStatus
                        ? rawStatus.toUpperCase()
                        : 'UNMARKED';
                const badgeClass =
                  rawStatus === 'approved'
                    ? 'bg-emerald-50 text-emerald-700'
                    : rawStatus === 'rejected'
                      ? 'bg-red-50 text-red-700'
                      : rawStatus
                        ? 'bg-amber-50 text-amber-700'
                        : 'bg-slate-100 text-slate-600';

                return (
                  <div
                    key={st.studentId}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                  >
                    <div>
                      <p className="font-medium text-slate-900">
                        {st.fullName} ({st.rollNumber})
                      </p>
                      <p className="text-xs text-slate-500">
                        {st.email}
                        {st.alternativeVerificationMode ? ' • Alternative Mode' : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-semibold uppercase ${badgeClass}`}
                      >
                        {badgeLabel}
                      </span>
                      {st.attendance?.hasEvidencePhoto && st.attendance?.id && (
                        <button
                          type="button"
                          disabled={loadingEvidence}
                          onClick={() =>
                            openEvidencePhoto(
                              st.attendance!.id,
                              `${st.fullName} (${st.rollNumber})`
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Photo
                        </button>
                      )}
                      <AttendanceStatusPill
                        pillId={`roster-${st.studentId}`}
                        status={st.attendance?.status || null}
                        compact
                        onChange={(decision) => markManualAttendance(st.studentId, decision)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Decrypted Student Verification Photo Modal */}
      {evidenceModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/75 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Student Verification Photo</h3>
                <p className="text-xs text-slate-500">{evidenceModal.studentLabel}</p>
              </div>
              <button
                type="button"
                onClick={() => setEvidenceModal(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
              <img
                src={evidenceModal.dataUrl}
                alt="Student capture evidence"
                className="max-h-96 w-full object-contain"
              />
            </div>

            <p className="mt-2 text-[11px] text-slate-500">
              Auto-purged after {new Date(evidenceModal.expiresAt).toLocaleString()}
            </p>

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => reviewDecision(evidenceModal.recordId, 'approved')}
                className="flex-1 rounded-lg bg-emerald-600 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                Approve (Present)
              </button>
              <button
                type="button"
                onClick={() => reviewDecision(evidenceModal.recordId, 'rejected')}
                className="flex-1 rounded-lg bg-red-600 py-2 text-xs font-semibold text-white hover:bg-red-700"
              >
                Reject (Absent)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Session Photo Review Gallery Modal (all students who tried to mark attendance) */}
      {galleryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
          <div className="max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Attendance Photo Review — {galleryModal.title}
                </h3>
                <p className="text-xs text-slate-500">
                  All student capture photos from this session. Visually verify and override any
                  submission below.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGalleryModal(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {loadingGallery ? (
              <p className="py-12 text-center text-sm text-slate-500">
                Decrypting student photos...
              </p>
            ) : galleryModal.items.length === 0 ? (
              <p className="py-12 text-center text-sm text-slate-500">
                No students attempted attendance in this session yet.
              </p>
            ) : (
              <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {galleryModal.items.map((item) => {
                  const statusLabel =
                    item.status === 'approved'
                      ? 'Marked as Present'
                      : item.status === 'rejected'
                        ? 'Marked Absent'
                        : 'Flagged';
                  const statusStyle =
                    item.status === 'approved'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : item.status === 'rejected'
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200';

                  return (
                    <div
                      key={item.recordId}
                      className={`flex flex-col justify-between rounded-xl border p-4 ${
                        item.status === 'flagged'
                          ? 'border-amber-300 bg-amber-50'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div>
                        <div className="aspect-[4/3] w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                          {item.dataUrl ? (
                            <img
                              src={item.dataUrl}
                              alt={item.studentName}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-slate-400">
                              No photo ({item.submissionMethod})
                            </div>
                          )}
                        </div>

                        <div className="mt-3 flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              {item.studentName}
                            </p>
                            <p className="text-xs text-slate-500">{item.rollNumber}</p>
                          </div>
                          <span
                            className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${statusStyle}`}
                          >
                            {statusLabel}
                          </span>
                        </div>

                        <p className="mt-2 text-[11px] text-slate-600">
                          Face:{' '}
                          {item.faceConfidence !== null
                            ? `${(item.faceConfidence * 100).toFixed(1)}%`
                            : 'N/A'}{' '}
                          • Room:{' '}
                          {item.environmentConfidence !== null
                            ? `${(item.environmentConfidence * 100).toFixed(1)}%`
                            : 'No Ref'}{' '}
                          • Live:{' '}
                          {item.livenessScore !== null
                            ? `${(item.livenessScore * 100).toFixed(1)}%`
                            : 'N/A'}
                        </p>

                        {item.riskFlags.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {item.riskFlags.map((flag) => (
                              <span
                                key={flag}
                                className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                              >
                                {flag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="mt-4 border-t border-slate-100 pt-3">
                        <AttendanceStatusPill
                          pillId={`gallery-${item.recordId}`}
                          status={item.status}
                          onChange={(decision) => reviewDecision(item.recordId, decision)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {galleryModal.totalPages > 1 && (
              <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4 text-xs text-slate-600">
                <span>
                  Page {galleryModal.page} of {galleryModal.totalPages} ({galleryModal.total} submissions)
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={loadingGallery || galleryModal.page <= 1}
                    onClick={() => {
                      const [subjectCode, batchCode] = galleryModal.title.split(' — ');
                      openSessionGallery(
                        { id: galleryModal.sessionId, subjectCode, batchCode },
                        galleryModal.page - 1
                      );
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={loadingGallery || galleryModal.page >= galleryModal.totalPages}
                    onClick={() => {
                      const [subjectCode, batchCode] = galleryModal.title.split(' — ');
                      openSessionGallery(
                        { id: galleryModal.sessionId, subjectCode, batchCode },
                        galleryModal.page + 1
                      );
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
