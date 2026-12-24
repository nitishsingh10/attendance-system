/**
 * Typed HTTP client for the Express 5 Backend API.
 * Never embeds mock data; surfaces authentic server errors and empty states.
 */

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

const TOKEN_STORAGE_KEY = 'pw_attendance_jwt';

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (token) {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = res.status;
    err.code = data.code;
    throw err;
  }

  return data as T;
}

export interface AuthUser {
  id: string;
  email: string;
  role: 'admin' | 'teacher' | 'student';
  fullName: string;
  avatarUrl?: string | null;
  registrationCompleted: boolean;
}

export interface CourseBreakdownItem {
  batchSubjectId: string;
  subjectCode: string;
  subjectName: string;
  teacherName: string;
  credits: number;
  minAttendancePercent: number;
  attended: number;
  missed: number;
  pendingOrFlagged: number;
  totalSessions: number;
  percentage: number;
  standing: 'Good' | 'Warning' | 'Poor' | 'No Classes';
}
