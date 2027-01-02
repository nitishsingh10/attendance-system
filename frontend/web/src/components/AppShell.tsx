'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { LogOut, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';

export function AppShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const { user, logout } = useAuth();
  const router = useRouter();

  const roleColors: Record<string, string> = {
    admin: 'bg-slate-900 text-white',
    teacher: 'bg-blue-700 text-white',
    student: 'bg-emerald-700 text-white',
  };

  const initials = (user?.fullName || user?.email || 'U')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold tracking-tight text-slate-900 sm:text-lg">
                {title}
              </h1>
              {subtitle && (
                <p className="truncate text-xs font-medium text-slate-500">{subtitle}</p>
              )}
            </div>
          </div>

          {user && (
            <div className="flex shrink-0 items-center gap-3">
              <div className="hidden items-center gap-2.5 sm:flex">
                <div className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 bg-slate-100 text-xs font-bold text-slate-700">
                  {initials}
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold leading-tight text-slate-900">
                    {user.fullName}
                  </p>
                  <p className="text-xs text-slate-500">{user.email}</p>
                </div>
              </div>
              <span
                className={`rounded-md px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider ${
                  roleColors[user.role] || 'bg-slate-700 text-white'
                }`}
              >
                {user.role}
              </span>
              <button
                type="button"
                onClick={() => {
                  logout();
                  router.push('/');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100 sm:text-sm"
              >
                <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
    </div>
  );
}
