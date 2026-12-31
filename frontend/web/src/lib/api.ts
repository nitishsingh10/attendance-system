/**
 * Typed HTTP client for the Express 5 Backend API.
 * Never embeds mock data; surfaces authentic server errors and empty states.
 */

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'pw-web');

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    credentials: 'include',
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
