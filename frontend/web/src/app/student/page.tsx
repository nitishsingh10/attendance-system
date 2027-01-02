'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Calendar, BookOpen, RefreshCw, Smartphone, X } from 'lucide-react';
import { apiFetch, CourseBreakdownItem } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { AppShell } from '@/components/AppShell';
import { CourseBreakdownCard } from '@/components/CourseBreakdownCard';
import { AnnouncementBanner, CampusAnnouncement } from '@/components/AnnouncementBanner';

interface StudentDashboardResponse {
  student: {
    fullName: string;
    email: string;
    rollNumber: string;
    batch: { code: string; name: string; program: string };
    faceEnrolled: boolean;
    alternativeVerificationMode: boolean;
  };
  overall: {
    attended: number;
    missed: number;
    totalSessions: number;
    percentage: number;
  };
  courses: CourseBreakdownItem[];
}

interface SubjectHistoryItem {
  sessionId: string;
  startedAt: string;
  sessionStatus: string;
  classroom: string;
  attendanceStatus: string;
  submissionMethod: string | null;
  submittedAt: string | null;
  reviewNotes: string | null;
}

interface ScheduleEvent {
  id: string;
  summary: string;
  location: string | null;
  startTime: string;
  endTime: string;
  isAllDay?: boolean;
  source?: 'admin_schedule' | 'faculty_class' | 'student_calendar';
  scheduleStatus?: 'scheduled' | 'rescheduled' | 'cancelled';
  subjectCode: string | null;
  subjectName: string | null;
  teacherName: string | null;
  classroomCode: string | null;
}

export default function StudentDashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  const [tab, setTab] = useState<'courses' | 'schedule'>('courses');
  const [data, setData] = useState<StudentDashboardResponse | null>(null);
  const [schedule, setSchedule] = useState<ScheduleEvent[]>([]);
  const [announcements, setAnnouncements] = useState<CampusAnnouncement[]>([]);
  const [calendarConnected, setCalendarConnected] = useState(false);
  const [syncingCal, setSyncingCal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedCourse, setSelectedCourse] = useState<CourseBreakdownItem | null>(null);
  const [history, setHistory] = useState<SubjectHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/');
      return;
    }
    if (user.role !== 'student') {
      router.replace(user.role === 'admin' ? '/admin' : '/teacher');
      return;
    }
    if (!user.registrationCompleted) {
      router.replace('/register');
      return;
    }

    Promise.all([
      apiFetch<StudentDashboardResponse>('/api/v1/student/dashboard'),
      apiFetch<{ calendarConnected: boolean; events: ScheduleEvent[] }>(
        '/api/v1/student/schedule'
      ),
      apiFetch<{ announcements: CampusAnnouncement[] }>('/api/v1/student/announcements'),
    ])
      .then(([dash, sched, ann]) => {
        setData(dash);
        setSchedule(sched.events);
        setCalendarConnected(Boolean(sched.calendarConnected));
        setAnnouncements(ann.announcements || []);
      })
      .catch((err) => setError(err.message));
  }, [user, loading, router]);

  const syncStudentCalendar = async () => {
    setError(null);
    setSyncingCal(true);
    try {
      const res = await apiFetch<{ calendarConnected: boolean; events: ScheduleEvent[] }>(
        '/api/v1/student/calendar/sync',
        { method: 'POST' }
      );
      setSchedule(res.events);
      setCalendarConnected(Boolean(res.calendarConnected));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Calendar sync failed');
    } finally {
      setSyncingCal(false);
    }
  };

  const connectGoogleCalendar = async () => {
    setError(null);
    try {
      const redirectUri = `${window.location.origin}/auth/callback`;
      const res = await apiFetch<{ url: string }>(
        `/api/v1/auth/google/url?includeCalendar=true&roleHint=student&redirectUri=${encodeURIComponent(
          redirectUri
        )}`
      );
      window.location.href = res.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Google Calendar auth');
    }
  };

  const openDetails = async (course: CourseBreakdownItem) => {
    setSelectedCourse(course);
    setLoadingHistory(true);
    try {
      const res = await apiFetch<{ history: SubjectHistoryItem[] }>(
        `/api/v1/student/subjects/${course.batchSubjectId}/history`
      );
      setHistory(res.history);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load subject history');
    } finally {
      setLoadingHistory(false);
    }
  };

  return (
    <AppShell
      title="Student Attendance"
      subtitle={data ? `${data.student.rollNumber} • ${data.student.batch.code}` : undefined}
    >
      {/* Slim Header Bar */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setTab('courses')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'courses'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            Courses
          </button>
          <button
            type="button"
            onClick={() => setTab('schedule')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              tab === 'schedule'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Calendar className="h-3.5 w-3.5" />
            Schedule
          </button>
        </div>

        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
            <Smartphone className="h-3.5 w-3.5 text-blue-700" />
            Mark via mobile app
          </span>
          {data && (
            <span className="rounded-md bg-slate-900 px-3 py-1 text-xs font-semibold tabular-nums text-white">
              {data.overall.percentage.toFixed(1)}% Overall
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-6 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          {error}
        </div>
      )}

      <AnnouncementBanner announcements={announcements} />

      {tab === 'courses' && (
        <>
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold tracking-tight text-slate-900">Course Breakdown</h2>
            <span className="text-sm font-medium text-slate-500">
              {data ? `${data.courses.length} courses` : '—'}
            </span>
          </div>

          {data && data.courses.length === 0 ? (
            <div className="mt-4 rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              No subjects assigned to {data.student.batch.code} yet.
            </div>
          ) : (
            <div className="mt-5 grid gap-5 md:grid-cols-2">
              {data?.courses.map((course) => (
                <CourseBreakdownCard
                  key={course.batchSubjectId}
                  course={course}
                  onViewDetails={openDetails}
                />
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'schedule' && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold tracking-tight text-slate-900">
                Timetable &amp; Google Calendar
              </h2>
              <p className="text-xs text-slate-500">
                Includes batch classes and all upcoming schedules from your Google Calendar
              </p>
            </div>
            <button
              type="button"
              disabled={syncingCal}
              onClick={calendarConnected ? syncStudentCalendar : connectGoogleCalendar}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingCal ? 'animate-spin' : ''}`} />
              {calendarConnected
                ? syncingCal
                  ? 'Syncing...'
                  : 'Sync Google Calendar'
                : 'Connect Google Calendar'}
            </button>
          </div>
          {schedule.length === 0 ? (
            <div className="mt-4 rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              {calendarConnected
                ? 'No upcoming schedules found in your Google Calendar or batch classes.'
                : 'Connect your Google Calendar above to sync all your schedules into the timetable.'}
            </div>
          ) : (
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {schedule.map((ev) => {
                const isClass =
                  ev.source === 'faculty_class' || ev.source === 'admin_schedule';
                const isCancelled = ev.scheduleStatus === 'cancelled';
                const isRescheduled = ev.scheduleStatus === 'rescheduled';
                return (
                  <div
                    key={ev.id}
                    className={`rounded-xl border p-4 ${
                      isCancelled
                        ? 'border-red-200 bg-red-50/40'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-semibold ${
                          isClass
                            ? 'bg-blue-50 text-blue-700'
                            : 'bg-indigo-50 text-indigo-700'
                        }`}
                      >
                        {isClass ? ev.subjectCode || 'CLASS' : 'CALENDAR'}
                      </span>
                      {isRescheduled && (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-800">
                          Rescheduled
                        </span>
                      )}
                      {isCancelled && (
                        <span className="rounded bg-red-100 px-2 py-0.5 text-[10px] font-bold uppercase text-red-700">
                          Cancelled
                        </span>
                      )}
                    </div>
                    <p
                      className={`mt-2 text-sm font-semibold text-slate-900 ${
                        isCancelled ? 'line-through opacity-60' : ''
                      }`}
                    >
                      {ev.summary}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {ev.isAllDay
                        ? `${new Date(ev.startTime).toLocaleDateString()} • All day`
                        : `${new Date(ev.startTime).toLocaleString([], {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })} – ${new Date(ev.endTime).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`}
                    </p>
                    {(ev.classroomCode || ev.location || ev.teacherName) && (
                      <p className="mt-1 text-xs text-slate-600">
                        {ev.classroomCode
                          ? `Room ${ev.classroomCode}`
                          : ev.location || 'Location not specified'}
                        {ev.teacherName ? ` • ${ev.teacherName}` : ''}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Subject Session Details Modal */}
      {selectedCourse && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                    {selectedCourse.subjectCode}
                  </span>
                  <span className="text-xs text-slate-500">{selectedCourse.teacherName}</span>
                </div>
                <h3 className="mt-1.5 text-lg font-bold text-slate-900">
                  {selectedCourse.subjectName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCourse(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4">
              {loadingHistory ? (
                <p className="py-8 text-center text-sm text-slate-500">Loading sessions...</p>
              ) : history.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-500">No sessions recorded yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {history.map((item) => {
                    const statusStyle =
                      item.attendanceStatus === 'approved'
                        ? 'bg-emerald-50 text-emerald-700'
                        : item.attendanceStatus === 'flagged' || item.attendanceStatus === 'pending'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-red-50 text-red-700';

                    return (
                      <div
                        key={item.sessionId}
                        className="flex items-center justify-between gap-4 py-3 text-sm"
                      >
                        <div>
                          <p className="font-medium text-slate-900">
                            {new Date(item.startedAt).toLocaleString()}
                          </p>
                          <p className="text-xs text-slate-500">
                            {item.classroom}
                            {item.reviewNotes ? ` • ${item.reviewNotes}` : ''}
                          </p>
                        </div>
                        <span
                          className={`rounded-md px-2.5 py-1 text-xs font-semibold uppercase ${statusStyle}`}
                        >
                          {item.attendanceStatus}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
