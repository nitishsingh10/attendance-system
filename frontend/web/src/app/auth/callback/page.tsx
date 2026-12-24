'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';

function CallbackInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { loginWithGoogleCode } = useAuth();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const roleHint = state === 'teacher' ? 'teacher' : state === 'student' ? 'student' : undefined;
    const oauthError = searchParams.get('error');

    if (oauthError) {
      setError(`Google sign-in returned error: ${oauthError}`);
      return;
    }
    if (!code) {
      setError('Missing authorization code from Google OAuth callback.');
      return;
    }

    const redirectUri = `${window.location.origin}/auth/callback`;
    loginWithGoogleCode(code, redirectUri, roleHint)
      .then(({ user, requiresRegistration }) => {
        if (user.role === 'admin') router.replace('/admin');
        else if (user.role === 'teacher') router.replace('/teacher');
        else router.replace(requiresRegistration ? '/register' : '/student');
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Authentication failed');
      });
  }, [searchParams, loginWithGoogleCode, router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center">
        {error ? (
          <>
            <h1 className="text-lg font-semibold text-red-600">Sign-in Failed</h1>
            <p className="mt-2 text-sm text-slate-600">{error}</p>
            <button
              type="button"
              onClick={() => router.replace('/')}
              className="mt-6 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Return to Sign In
            </button>
          </>
        ) : (
          <>
            <h1 className="text-lg font-semibold text-slate-900">Verifying Google Account...</h1>
            <p className="mt-2 text-sm text-slate-500">
              Validating institutional domain and issuing your session token.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-sm text-slate-600">
          Processing authentication...
        </div>
      }
    >
      <CallbackInner />
    </Suspense>
  );
}
