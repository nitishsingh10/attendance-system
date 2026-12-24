'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2 } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { AppShell } from '@/components/AppShell';

interface BatchOption {
  id: string;
  code: string;
  name: string;
  program: string;
  academicYear: string;
  semester: number;
}

export default function StudentRegisterPage() {
  const { user, loading, refreshUser } = useAuth();
  const router = useRouter();

  const [batches, setBatches] = useState<BatchOption[]>([]);
  const [fullName, setFullName] = useState('');
  const [rollNumber, setRollNumber] = useState('');
  const [batchId, setBatchId] = useState('');
  const [phone, setPhone] = useState('');
  const [biometricConsentGiven, setBiometricConsentGiven] = useState(true);
  const [alternativeVerificationMode, setAlternativeVerificationMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    if (user.registrationCompleted) {
      router.replace('/student');
      return;
    }

    setFullName(user.fullName || '');
    apiFetch<{ batches: BatchOption[] }>('/api/v1/auth/batches')
      .then((res) => {
        setBatches(res.batches);
        if (res.batches[0]) setBatchId(res.batches[0].id);
      })
      .catch((err) => setError(err.message));
  }, [user, loading, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiFetch('/api/v1/auth/student/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          rollNumber,
          batchId,
          phone: phone || null,
          biometricConsentGiven,
          alternativeVerificationMode,
        }),
      });
      await refreshUser();
      router.replace('/student');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell
      title="Student Registration & Verification"
      subtitle="Verify your @pwioi.com profile details to activate your account"
    >
      <div className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-8">
        <div className="flex items-center gap-2 text-emerald-700">
          <CheckCircle2 className="h-5 w-5" />
          <span className="text-sm font-semibold">Verified Google Account: {user?.email}</span>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700">Full Name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-blue-700 focus:outline-none"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-sm font-medium text-slate-700">
                Roll Number / Student ID
              </label>
              <input
                type="text"
                required
                placeholder="e.g., PWIOI25CS042"
                value={rollNumber}
                onChange={(e) => setRollNumber(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm uppercase focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700">Phone Number</label>
              <input
                type="tel"
                placeholder="+91 98XXXXXXXX"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700">Academic Batch</label>
            {batches.length === 0 ? (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                No batches have been created by the Administrator yet. Ask Admin to add batches in
                the Admin Dashboard.
              </p>
            ) : (
              <select
                required
                value={batchId}
                onChange={(e) => setBatchId(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm focus:border-blue-700 focus:outline-none"
              >
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name} ({b.program})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              Biometric Privacy Consent
            </p>
            <label className="flex items-start gap-2.5 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={biometricConsentGiven}
                onChange={(e) => {
                  setBiometricConsentGiven(e.target.checked);
                  if (e.target.checked) setAlternativeVerificationMode(false);
                }}
                className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-700"
              />
              <span>
                I consent to encrypted facial embedding storage solely for classroom attendance
                verification. Raw enrollment photos are deleted immediately after processing, and I
                may withdraw consent at any time.
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={alternativeVerificationMode}
                onChange={(e) => {
                  setAlternativeVerificationMode(e.target.checked);
                  if (e.target.checked) setBiometricConsentGiven(false);
                }}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
              />
              <span>
                Opt out of facial biometrics and request alternative manual faculty verification.
              </span>
            </label>
          </div>

          <button
            type="submit"
            disabled={submitting || batches.length === 0}
            className="w-full rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? 'Verifying & Saving...' : 'Verify & Complete Registration'}
          </button>
        </form>
      </div>
    </AppShell>
  );
}
