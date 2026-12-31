/**
 * Mobile API Client. Automatically attaches `X-Client-Platform: mobile-app`
 * and JWT token stored in SecureStore (or localStorage during browser preview).
 */
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

export const API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:4000';
const JWT_STORE = 'pw_att_student_jwt';
const PKCE_VERIFIER_STORE = 'pw_att_pkce_verifier';

export async function getPkceCodeVerifier(): Promise<string | null> {
  if (Platform.OS === 'web') {
    return typeof window !== 'undefined' ? window.sessionStorage.getItem(PKCE_VERIFIER_STORE) : null;
  }
  return SecureStore.getItemAsync(PKCE_VERIFIER_STORE);
}

export async function setPkceCodeVerifier(verifier: string | null): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return;
    if (verifier) window.sessionStorage.setItem(PKCE_VERIFIER_STORE, verifier);
    else window.sessionStorage.removeItem(PKCE_VERIFIER_STORE);
    return;
  }
  if (verifier) {
    await SecureStore.setItemAsync(PKCE_VERIFIER_STORE, verifier);
  } else {
    await SecureStore.deleteItemAsync(PKCE_VERIFIER_STORE);
  }
}

export async function getAuthToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    return typeof window !== 'undefined' ? window.localStorage.getItem(JWT_STORE) : null;
  }
  return SecureStore.getItemAsync(JWT_STORE);
}

export async function setAuthToken(token: string | null): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return;
    if (token) window.localStorage.setItem(JWT_STORE, token);
    else window.localStorage.removeItem(JWT_STORE);
    return;
  }
  if (token) {
    await SecureStore.setItemAsync(JWT_STORE, token);
  } else {
    await SecureStore.deleteItemAsync(JWT_STORE);
  }
}

export async function mobileFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = await getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Client-Platform': 'mobile-app',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || data.message || `HTTP ${res.status}`) as Error & {
      status?: number;
      code?: string;
      retryRequired?: boolean;
      nextChallenge?: unknown;
    };
    err.status = res.status;
    err.code = data.code;
    err.retryRequired = Boolean(data.retryRequired);
    err.nextChallenge = data.nextChallenge;
    throw err;
  }

  return data as T;
}
