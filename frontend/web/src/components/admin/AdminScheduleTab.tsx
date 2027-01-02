'use client';

import React, { useMemo, useState } from 'react';
import { CalendarClock, Edit3, Plus, Trash2, X, Ban, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '@/lib/api';

export interface ScheduledClassRow {
  id: string;
  batchSubjectId: string;
  batchId: string;
  batchCode: string;
  batchName: string;
  subjectCode: string;
  subjectName: string;
  teacherId: string | null;
  teacherName: string | null;
  classroomId: string | null;
  classroomCode: string | null;
  classroomName: string | null;
  title: string | null;
  notes: string | null;
  startTime: string;
  endTime: string;
  status: 'scheduled' | 'rescheduled' | 'cancelled';
}

interface Props {
  schedules: ScheduledClassRow[];
  batches: Array<{ id: string; code: string; name: string }>;
  batchSubjects: Array<{
    id: string;
    batchId: string;
    batchCode: string;
    subjectCode: string;
    subjectName: string;
    teacherName: string | null;
  }>;
  classrooms: Array<{ id: string; code: string; name: string }>;
  onReload: () => Promise<void>;
  onFeedback: (err: string | null, notice: string | null) => void;
}

function toLocalDateStr(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toLocalTimeStr(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${min}`;
}

export function AdminScheduleTab({
  schedules,
  batches,
  batchSubjects,
  classrooms,
  onReload,
  onFeedback,
}: Props) {
  const [batchSubjectId, setBatchSubjectId] = useState(batchSubjects[0]?.id || '');
  const [classroomId, setClassroomId] = useState('');
  const [dateStr, setDateStr] = useState(toLocalDateStr());
  const [startTimeStr, setStartTimeStr] = useState('09:00');
  const [endTimeStr, setEndTimeStr] = useState('10:00');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [repeatWeeks, setRepeatWeeks] = useState(1);
  const [busy, setBusy] = useState(false);

  const [filterBatchId, setFilterBatchId] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'cancelled'>('all');

  // Edit / Reschedule modal state
  const [editing, setEditing] = useState<ScheduledClassRow | null>(null);
  const [editBatchSubjectId, setEditBatchSubjectId] = useState('');
  const [editClassroomId, setEditClassroomId] = useState('');
  const [editDateStr, setEditDateStr] = useState('');
  const [editStartTimeStr, setEditStartTimeStr] = useState('');
  const [editEndTimeStr, setEditEndTimeStr] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editStatus, setEditStatus] = useState<'scheduled' | 'rescheduled' | 'cancelled'>('scheduled');

  const applyDurationPreset = (minutes: number, isEdit = false) => {
    const startVal = isEdit ? editStartTimeStr : startTimeStr;
    const [hh, mm] = startVal.split(':').map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return;
    const total = (hh * 60 + mm + minutes) % (24 * 60);
    const nextH = String(Math.floor(total / 60)).padStart(2, '0');
    const nextM = String(total % 60).padStart(2, '0');
    if (isEdit) setEditEndTimeStr(`${nextH}:${nextM}`);
    else setEndTimeStr(`${nextH}:${nextM}`);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetBsId = batchSubjectId || batchSubjects[0]?.id;
    if (!targetBsId) {
      onFeedback('Create a Batch-Subject assignment first under Batches & Subjects.', null);
      return;
    }

    const start = new Date(`${dateStr}T${startTimeStr}:00`);
    const end = new Date(`${dateStr}T${endTimeStr}:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      onFeedback('End time must be after start time on the selected date.', null);
      return;
    }

    setBusy(true);
    onFeedback(null, null);
    try {
      const res = await apiFetch<{ count: number }>('/api/v1/admin/schedules', {
        method: 'POST',
        body: JSON.stringify({
          batchSubjectId: targetBsId,
          classroomId: classroomId || null,
          title: title.trim() || null,
          notes: notes.trim() || null,
          startTime: start.toISOString(),
          endTime: end.toISOString(),
          repeatWeeks,
        }),
      });
      setTitle('');
      setNotes('');
      setRepeatWeeks(1);
      onFeedback(
        null,
        res.count > 1
          ? `Scheduled ${res.count} weekly class sessions.`
          : 'Class session scheduled and pushed to faculty & student timetables.'
      );
      await onReload();
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Failed to schedule class', null);
    } finally {
      setBusy(false);
    }
  };

  const openEditModal = (row: ScheduledClassRow) => {
    setEditing(row);
    setEditBatchSubjectId(row.batchSubjectId);
    setEditClassroomId(row.classroomId || '');
    setEditDateStr(toLocalDateStr(row.startTime));
    setEditStartTimeStr(toLocalTimeStr(row.startTime));
    setEditEndTimeStr(toLocalTimeStr(row.endTime));
    setEditTitle(row.title || '');
    setEditNotes(row.notes || '');
    setEditStatus(row.status);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const start = new Date(`${editDateStr}T${editStartTimeStr}:00`);
    const end = new Date(`${editDateStr}T${editEndTimeStr}:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      onFeedback('Updated end time must be after start time.', null);
      return;
    }

    setBusy(true);
    onFeedback(null, null);
    try {
      const timeChanged =
        start.getTime() !== new Date(editing.startTime).getTime() ||
        end.getTime() !== new Date(editing.endTime).getTime();

      await apiFetch(`/api/v1/admin/schedules/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          batchSubjectId: editBatchSubjectId,
          classroomId: editClassroomId || null,
          title: editTitle.trim() || null,
          notes: editNotes.trim() || null,
          startTime: start.toISOString(),
          endTime: end.toISOString(),
          status:
            timeChanged && editStatus === 'scheduled' ? 'rescheduled' : editStatus,
        }),
      });
      setEditing(null);
      onFeedback(null, 'Class schedule updated across Teacher and Student timetables.');
      await onReload();
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Failed to update schedule', null);
    } finally {
      setBusy(false);
    }
  };

  const quickToggleCancel = async (row: ScheduledClassRow) => {
    setBusy(true);
    onFeedback(null, null);
    try {
      const nextStatus = row.status === 'cancelled' ? 'scheduled' : 'cancelled';
      await apiFetch(`/api/v1/admin/schedules/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      onFeedback(
        null,
        nextStatus === 'cancelled' ? 'Class marked as cancelled.' : 'Cancelled class restored.'
      );
      await onReload();
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Action failed', null);
    } finally {
      setBusy(false);
    }
  };

  const deleteSchedule = async (id: string) => {
    setBusy(true);
    onFeedback(null, null);
    try {
      await apiFetch(`/api/v1/admin/schedules/${id}`, { method: 'DELETE' });
      onFeedback(null, 'Scheduled slot removed.');
      await onReload();
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Failed to delete slot', null);
    } finally {
      setBusy(false);
    }
  };

  const filtered = useMemo(() => {
    return schedules.filter((row) => {
      if (filterBatchId && row.batchId !== filterBatchId) return false;
      if (filterStatus === 'active' && row.status === 'cancelled') return false;
      if (filterStatus === 'cancelled' && row.status !== 'cancelled') return false;
      return true;
    });
  }, [schedules, filterBatchId, filterStatus]);

  const groupedByDay = useMemo(() => {
    const groups = new Map<string, ScheduledClassRow[]>();
    for (const row of filtered) {
      const dayKey = new Date(row.startTime).toLocaleDateString([], {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
      const arr = groups.get(dayKey) || [];
      arr.push(row);
      groups.set(dayKey, arr);
    }
    return Array.from(groups.entries());
  }, [filtered]);

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left: Schedule New Class Form */}
      <form
        onSubmit={handleCreate}
        className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-4 self-start"
      >
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <Plus className="h-4 w-4 text-blue-700" />
          <h2 className="text-base font-bold text-slate-900">Schedule Class</h2>
        </div>

        {batchSubjects.length === 0 ? (
          <p className="rounded-lg bg-amber-50 p-3 text-xs font-medium text-amber-800">
            Assign a subject &amp; teacher to a batch in <strong>Batches &amp; Subjects</strong>{' '}
            before scheduling classes.
          </p>
        ) : (
          <>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Subject &amp; Batch
              </label>
              <select
                required
                value={batchSubjectId || batchSubjects[0]?.id || ''}
                onChange={(e) => setBatchSubjectId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {batchSubjects.map((bs) => (
                  <option key={bs.id} value={bs.id}>
                    [{bs.batchCode}] {bs.subjectCode} — {bs.subjectName}{' '}
                    {bs.teacherName ? `(${bs.teacherName})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Classroom
              </label>
              <select
                value={classroomId}
                onChange={(e) => setClassroomId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Room TBD / Unassigned</option>
                {classrooms.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Date
              </label>
              <input
                type="date"
                required
                value={dateStr}
                onChange={(e) => setDateStr(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Start Time
                </label>
                <input
                  type="time"
                  required
                  value={startTimeStr}
                  onChange={(e) => setStartTimeStr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  End Time
                </label>
                <input
                  type="time"
                  required
                  value={endTimeStr}
                  onChange={(e) => setEndTimeStr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500">Quick duration:</span>
              {[50, 60, 90, 120].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => applyDurationPreset(mins, false)}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  +{mins}m
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Repeat Weekly
                </label>
                <select
                  value={repeatWeeks}
                  onChange={(e) => setRepeatWeeks(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value={1}>Single Session</option>
                  <option value={2}>2 Weeks</option>
                  <option value={4}>4 Weeks</option>
                  <option value={8}>8 Weeks</option>
                  <option value={12}>12 Weeks</option>
                  <option value={16}>16 Weeks</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Custom Label (Opt)
                </label>
                <input
                  type="text"
                  placeholder="e.g., Extra Lab"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Instructions / Notes (Optional)
              </label>
              <input
                type="text"
                placeholder="Bring laptops / Quiz in first 15 min"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? 'Saving Schedule...' : 'Publish Class Schedule'}
            </button>
          </>
        )}
      </form>

      {/* Right: Master Schedule Feed & Time Changes */}
      <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Institutional Class Timetable ({filtered.length})
              </h2>
              <p className="text-xs text-slate-500">
                Changes sync instantly to Teacher &amp; Student web/mobile schedules.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filterBatchId}
              onChange={(e) => setFilterBatchId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="">All Batches</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>

            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
              {(['all', 'active', 'cancelled'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setFilterStatus(st)}
                  className={`rounded-md px-2.5 py-1 capitalize ${
                    filterStatus === st
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
        </div>

        {groupedByDay.length === 0 ? (
          <div className="py-12 text-center">
            <CalendarClock className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm font-semibold text-slate-700">No upcoming classes scheduled</p>
            <p className="mt-1 text-xs text-slate-500">
              Use the left panel to schedule a single class or a recurring weekly block.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            {groupedByDay.map(([dayLabel, rows]) => (
              <div key={dayLabel}>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                  {dayLabel}
                </h3>
                <div className="space-y-2.5">
                  {rows.map((row) => {
                    const startStr = new Date(row.startTime).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                    const endStr = new Date(row.endTime).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    });

                    const statusBadge =
                      row.status === 'cancelled'
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : row.status === 'rescheduled'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200';

                    return (
                      <div
                        key={row.id}
                        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 ${
                          row.status === 'cancelled'
                            ? 'border-red-200 bg-red-50/40'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                              {startStr} – {endStr}
                            </span>
                            <span className="rounded bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-700">
                              {row.batchCode}
                            </span>
                            <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                              {row.subjectCode}
                            </span>
                            <span
                              className={`rounded border px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge}`}
                            >
                              {row.status}
                            </span>
                          </div>
                          <p
                            className={`mt-1.5 text-sm font-bold text-slate-900 ${
                              row.status === 'cancelled' ? 'line-through opacity-70' : ''
                            }`}
                          >
                            {row.title || row.subjectName}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-600">
                            {row.teacherName || 'Unassigned Faculty'} •{' '}
                            {row.classroomCode
                              ? `Room ${row.classroomCode}${row.classroomName ? ` (${row.classroomName})` : ''}`
                              : 'Room TBD'}
                          </p>
                          {row.notes && (
                            <p className="mt-1 text-xs font-medium text-slate-500">Note: {row.notes}</p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Change Time / Edit
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => quickToggleCancel(row)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                              row.status === 'cancelled'
                                ? 'border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                : 'border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                            }`}
                          >
                            {row.status === 'cancelled' ? (
                              <>
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Restore
                              </>
                            ) : (
                              <>
                                <Ban className="h-3.5 w-3.5" />
                                Cancel
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => deleteSchedule(row.id)}
                            title="Delete class slot"
                            className="rounded-lg border border-red-200 bg-white p-1.5 text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Edit / Reschedule Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Change Time / Edit Class</h3>
                <p className="text-xs text-slate-500">
                  Changing timing automatically flags this slot as RESCHEDULED.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600">
                Subject &amp; Batch
              </label>
              <select
                value={editBatchSubjectId}
                onChange={(e) => setEditBatchSubjectId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {batchSubjects.map((bs) => (
                  <option key={bs.id} value={bs.id}>
                    [{bs.batchCode}] {bs.subjectCode} — {bs.subjectName}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600">
                  Classroom
                </label>
                <select
                  value={editClassroomId}
                  onChange={(e) => setEditClassroomId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">Room TBD</option>
                  {classrooms.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600">
                  Status
                </label>
                <select
                  value={editStatus}
                  onChange={(e) =>
                    setEditStatus(e.target.value as 'scheduled' | 'rescheduled' | 'cancelled')
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="scheduled">Scheduled</option>
                  <option value="rescheduled">Rescheduled</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600">Date</label>
                <input
                  type="date"
                  required
                  value={editDateStr}
                  onChange={(e) => setEditDateStr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600">Start</label>
                <input
                  type="time"
                  required
                  value={editStartTimeStr}
                  onChange={(e) => setEditStartTimeStr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600">End</label>
                <input
                  type="time"
                  required
                  value={editEndTimeStr}
                  onChange={(e) => setEditEndTimeStr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500">Quick duration:</span>
              {[50, 60, 90, 120].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => applyDurationPreset(mins, true)}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  +{mins}m
                </button>
              ))}
            </div>

            <input
              type="text"
              placeholder="Custom title (optional)"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="Notes / reason for change (optional)"
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {busy ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
