'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Calendar, ShieldCheck, Users } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';

export default function HomePage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);

  useEffect(() => {
    if (loading || !user) return;
    if (user.role === 'admin') router.replace('/admin');
    else if (user.role === 'teacher') router.replace('/teacher');
    else if (user.role === 'student') {
      router.replace(user.registrationCompleted ? '/student' : '/register');
    }
  }, [user, loading, router]);

  const startGoogleOAuth = async (includeCalendar: boolean, roleHint: 'student' | 'teacher') => {
    setError(null);
    setRedirecting(true);
    try {
      const redirectUri = `${window.location.origin}/auth/callback`;
      const res = await apiFetch<{ url: string }>(
        `/api/v1/auth/google/url?includeCalendar=${includeCalendar}&roleHint=${roleHint}&redirectUri=${encodeURIComponent(
          redirectUri
        )}`
      );
      window.location.href = res.url;
    } catch (err) {
      setRedirecting(false);
      setError(err instanceof Error ? err.message : 'Unable to start Google Sign-In');
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-6 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-white">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">PW Attendance</h1>
            <p className="text-xs text-slate-500">Secure Dynamic Attendance Portal</p>
          </div>
        </div>

        {error && (
          <div className="mt-5 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="mt-7 space-y-3">
          <button
            type="button"
            disabled={redirecting}
            onClick={() => startGoogleOAuth(false, 'student')}
            className="flex w-full items-center justify-center gap-2.5 rounded-xl bg-slate-900 px-5 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
          >
            <Users className="h-4 w-4" />
            {redirecting ? 'Redirecting...' : 'Sign in with Google'}
          </button>

          <button
            type="button"
            disabled={redirecting}
            onClick={() => startGoogleOAuth(true, 'teacher')}
            className="flex w-full items-center justify-center gap-2.5 rounded-xl bg-blue-700 px-5 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60"
          >
            <Calendar className="h-4 w-4" />
            {redirecting ? 'Redirecting...' : 'Faculty Sign in + Calendar'}
          </button>
        </div>

        <p className="mt-6 text-center text-xs text-slate-500">
          Admin: <span className="font-medium text-slate-700">connect@nitishsingh.in</span> •
          Attendance marking is mobile-app only
        </p>
      </div>
    </div>
  );
}
