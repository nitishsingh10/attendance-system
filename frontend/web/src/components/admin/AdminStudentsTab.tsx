'use client';

import React, { useMemo, useState } from 'react';
import { GraduationCap, Search } from 'lucide-react';
import { apiFetch } from '@/lib/api';

export interface AdminStudentRow {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  registrationCompleted: boolean;
  rollNumber: string;
  batchId: string;
  batchCode: string | null;
  batchName: string | null;
  faceEnrolled: boolean;
  alternativeVerificationMode: boolean;
  calendarConnected: boolean;
  activeDeviceCount: number;
}

interface Props {
  students: AdminStudentRow[];
  batches: Array<{ id: string; code: string; name: string }>;
  onReload: () => Promise<void>;
  onFeedback: (err: string | null, notice: string | null) => void;
}

export function AdminStudentsTab({ students, batches, onReload, onFeedback }: Props) {
  const [query, setQuery] = useState('');
  const [batchFilter, setBatchFilter] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return students.filter((s) => {
      if (batchFilter && s.batchId !== batchFilter) return false;
      if (!q) return true;
      return (
        s.fullName.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        s.rollNumber.toLowerCase().includes(q) ||
        (s.batchCode || '').toLowerCase().includes(q)
      );
    });
  }, [students, query, batchFilter]);

  const updateStudent = async (
    studentId: string,
    payload: Record<string, unknown>,
    notice: string
  ) => {
    setBusyId(studentId);
    onFeedback(null, null);
    try {
      await apiFetch(`/api/v1/admin/students/${studentId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      onFeedback(null, notice);
      await onReload();
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Student update failed', null);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-2">
          <GraduationCap className="h-5 w-5 text-slate-700" />
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Enrolled Students Directory ({filtered.length})
            </h2>
            <p className="text-xs text-slate-500">
              Manage student batches, biometric/device readiness, and fallback verification mode.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              placeholder="Search name, email, roll..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
          <select
            value={batchFilter}
            onChange={(e) => setBatchFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="">All Batches</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code}
              </option>
            ))}
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="py-12 text-center text-sm text-slate-500">
          No students matched your filter.
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 uppercase text-slate-500">
                <th className="py-2.5 pr-4">Student</th>
                <th className="py-2.5 pr-4">Roll No</th>
                <th className="py-2.5 pr-4">Batch</th>
                <th className="py-2.5 pr-4">Face / Device</th>
                <th className="py-2.5 pr-4">Fallback Mode</th>
                <th className="py-2.5 text-right">Account</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((s) => (
                <tr key={s.id}>
                  <td className="py-3 pr-4">
                    <p className="font-semibold text-slate-900">{s.fullName}</p>
                    <p className="text-slate-500">{s.email}</p>
                  </td>
                  <td className="py-3 pr-4 font-mono font-semibold text-slate-700">
                    {s.rollNumber}
                  </td>
                  <td className="py-3 pr-4">
                    <select
                      disabled={busyId === s.id}
                      value={s.batchId}
                      onChange={(e) =>
                        updateStudent(
                          s.id,
                          { batchId: e.target.value },
                          `Moved ${s.fullName} to new batch.`
                        )
                      }
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-800"
                    >
                      {batches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.code}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-3 pr-4">
                    <div className="flex flex-wrap gap-1.5">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                          s.faceEnrolled
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {s.faceEnrolled ? 'Face Ready' : 'No Face'}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                          s.activeDeviceCount > 0
                            ? 'bg-blue-50 text-blue-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {s.activeDeviceCount > 0 ? 'Device Bound' : 'No Device'}
                      </span>
                    </div>
                  </td>
                  <td className="py-3 pr-4">
                    <button
                      type="button"
                      disabled={busyId === s.id}
                      onClick={() =>
                        updateStudent(
                          s.id,
                          { alternativeVerificationMode: !s.alternativeVerificationMode },
                          `Updated alternative verification mode for ${s.fullName}.`
                        )
                      }
                      className={`rounded px-2.5 py-1 text-[10px] font-bold uppercase ${
                        s.alternativeVerificationMode
                          ? 'bg-amber-50 text-amber-800 border border-amber-200'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {s.alternativeVerificationMode ? 'Alt Enabled' : 'Standard'}
                    </button>
                  </td>
                  <td className="py-3 text-right">
                    <button
                      type="button"
                      disabled={busyId === s.id}
                      onClick={() =>
                        updateStudent(
                          s.id,
                          { isActive: !s.isActive },
                          s.isActive
                            ? `Suspended ${s.fullName}.`
                            : `Reactivated ${s.fullName}.`
                        )
                      }
                      className={`rounded-md px-2.5 py-1 text-[10px] font-bold uppercase ${
                        s.isActive
                          ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          : 'bg-red-50 text-red-700 hover:bg-red-100'
                      }`}
                    >
                      {s.isActive ? 'Active' : 'Suspended'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
