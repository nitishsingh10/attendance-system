'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { apiFetch, getStoredToken, setStoredToken, AuthUser } from '@/lib/api';

interface AuthContextValue {
  user: AuthUser | null;
  profile: Record<string, unknown> | null;
  loading: boolean;
  refreshUser: () => Promise<void>;
  loginWithGoogleIdToken: (idToken: string) => Promise<{
    user: AuthUser;
    requiresRegistration: boolean;
  }>;
  loginWithGoogleCode: (
    code: string,
    redirectUri?: string,
    roleHint?: 'student' | 'teacher'
  ) => Promise<{
    user: AuthUser;
    requiresRegistration: boolean;
  }>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setProfile(null);
      setLoading(false);
      return;
    }
    try {
      const res = await apiFetch<{ user: AuthUser; profile: Record<string, unknown> | null }>(
        '/api/v1/auth/me'
      );
      setUser(res.user);
      setProfile(res.profile);
    } catch {
      setStoredToken(null);
      setUser(null);
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const loginWithGoogleIdToken = async (idToken: string) => {
    const res = await apiFetch<{
      token: string;
      user: AuthUser;
      requiresRegistration: boolean;
    }>('/api/v1/auth/google/id-token', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    });
    setStoredToken(res.token);
    await refreshUser();
    return { user: res.user, requiresRegistration: res.requiresRegistration };
  };

  const loginWithGoogleCode = async (
    code: string,
    redirectUri?: string,
    roleHint?: 'student' | 'teacher'
  ) => {
    const res = await apiFetch<{
      token: string;
      user: AuthUser;
      requiresRegistration: boolean;
    }>('/api/v1/auth/google/code', {
      method: 'POST',
      body: JSON.stringify({ code, redirectUri, roleHint }),
    });
    setStoredToken(res.token);
    await refreshUser();
    return { user: res.user, requiresRegistration: res.requiresRegistration };
  };

  const logout = () => {
    setStoredToken(null);
    setUser(null);
    setProfile(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        refreshUser,
        loginWithGoogleIdToken,
        loginWithGoogleCode,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
