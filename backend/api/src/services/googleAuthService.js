/**
 * @fileoverview Google OAuth 2.0 authentication & Google Calendar API integration.
 *
 * Domain & Role Enforcement Rules:
 * - Admin: `ADMIN_EMAIL` (default: connect@nitishsingh.in) -> role 'admin'
 * - Teachers: `@pw.live` domain -> must already exist in the admin-curated `users` / `teachers` table
 * - Students: `@pwioi.com` domain -> can self-register & verify their profile details after Google Auth
 */
import { OAuth2Client } from 'google-auth-library';
import { eq } from 'drizzle-orm';
import { env, getAllowedGoogleClientIds } from '../config/env.js';
import { db } from '../db/index.js';
import { oauthTokens, teachers, students } from '../db/schema.js';
import { encryptAESGCM, decryptAESGCM } from './cryptoService.js';

function createOAuthClient(redirectUri = env.GOOGLE_REDIRECT_URI) {
  return new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, redirectUri);
}

/**
 * Verifies a Google ID token cryptographically against Google's JWKS.
 * Never decodes unverified JWT payloads.
 *
 * @param {string} idToken
 * @returns {Promise<{ sub: string, email: string, emailVerified: boolean, name: string, picture?: string, hd?: string }>}
 */
export async function verifyGoogleIdToken(idToken) {
  const allowedAudiences = getAllowedGoogleClientIds();
  if (allowedAudiences.length === 0) {
    const err = new Error(
      'Google OAuth is not configured on the server. Set GOOGLE_CLIENT_ID in backend/api/.env.'
    );
    err.statusCode = 503;
    throw err;
  }

  const client = createOAuthClient();
  const ticket = await client.verifyIdToken({
    idToken,
    audience: allowedAudiences,
  });

  const payload = ticket.getPayload();
  if (!payload || !payload.email || !payload.email_verified) {
    const err = new Error('Google account email is missing or unverified.');
    err.statusCode = 401;
    throw err;
  }

  return {
    sub: payload.sub,
    email: payload.email.toLowerCase().trim(),
    emailVerified: Boolean(payload.email_verified),
    name: payload.name || payload.email.split('@')[0],
    picture: payload.picture || null,
    hd: payload.hd ? payload.hd.toLowerCase() : null,
  };
}

/**
 * Determines the institutional role from a verified Google email.
 * In strict mode, only @pwioi.com (student), @pw.live (teacher), and ADMIN_EMAIL are allowed.
 * When ALLOW_OPEN_TEST_ROLES=true (testing phase), any verified Google email is allowed
 * as 'student' or 'teacher' (per roleHint).
 *
 * @param {string} email
 * @param {{ roleHint?: 'teacher' | 'student' | null, allowOpenTestRoles?: boolean }} [options]
 * @returns {'admin' | 'teacher' | 'student'}
 */
export function resolveRoleFromEmail(email, options = {}) {
  const { roleHint = null, allowOpenTestRoles = env.ALLOW_OPEN_TEST_ROLES } = options;
  const normalized = email.toLowerCase().trim();
  if (normalized === env.ADMIN_EMAIL.toLowerCase().trim()) {
    return 'admin';
  }
  const domain = normalized.split('@')[1];
  if (domain === 'pw.live') {
    return 'teacher';
  }
  if (domain === 'pwioi.com') {
    return 'student';
  }

  if (allowOpenTestRoles) {
    return roleHint === 'teacher' ? 'teacher' : 'student';
  }

  const err = new Error(
    'Access denied: Use @pwioi.com for students, @pw.live for teachers, or the authorized admin account.'
  );
  err.statusCode = 403;
  throw err;
}

/**
 * Builds the Google OAuth 2.0 Authorization URL.
 * When `includeCalendarScope` is true (for teachers), requests `calendar.readonly` with offline access.
 */
export function buildGoogleAuthUrl({ includeCalendarScope = false, state = '', redirectUri }) {
  const allowed = getAllowedGoogleClientIds();
  if (allowed.length === 0 || !env.GOOGLE_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET.startsWith('your-google')) {
    const err = new Error(
      'Google OAuth Client ID/Secret not configured. Update GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.'
    );
    err.statusCode = 503;
    throw err;
  }

  const client = createOAuthClient(redirectUri || env.GOOGLE_REDIRECT_URI);
  const scopes = ['openid', 'email', 'profile'];
  if (includeCalendarScope) {
    scopes.push('https://www.googleapis.com/auth/calendar.readonly');
  }

  return client.generateAuthUrl({
    access_type: 'offline',
    prompt: includeCalendarScope ? 'consent' : 'select_account',
    scope: scopes,
    state,
  });
}

/**
 * Exchanges a Google OAuth authorization code for ID token + access/refresh tokens.
 */
export async function exchangeGoogleCode(code, redirectUri) {
  const client = createOAuthClient(redirectUri || env.GOOGLE_REDIRECT_URI);
  const { tokens } = await client.getToken(code);
  if (!tokens.id_token) {
    const err = new Error('Google token exchange did not return an ID token.');
    err.statusCode = 401;
    throw err;
  }
  const profile = await verifyGoogleIdToken(tokens.id_token);
  return { profile, tokens };
}

/**
 * Encrypts and stores Google OAuth access & refresh tokens for a teacher.
 */
export async function storeEncryptedOAuthTokens(userId, tokens) {
  if (!tokens?.access_token) return;

  const accessEnc = encryptAESGCM(tokens.access_token, env.OAUTH_TOKEN_ENCRYPTION_KEY);
  let refreshEnc = null;
  if (tokens.refresh_token) {
    refreshEnc = encryptAESGCM(tokens.refresh_token, env.OAUTH_TOKEN_ENCRYPTION_KEY);
  }

  const expiresAt = tokens.expiry_date ? new Date(tokens.expiry_date) : new Date(Date.now() + 3500 * 1000);

  const existing = await db.query.oauthTokens.findFirst({
    where: eq(oauthTokens.userId, userId),
  });

  const values = {
    userId,
    provider: 'google',
    encryptedAccessToken: accessEnc.ciphertext,
    accessTokenIv: accessEnc.iv,
    accessTokenTag: accessEnc.authTag,
    scope: tokens.scope || existing?.scope || null,
    expiresAt,
    updatedAt: new Date(),
  };

  if (refreshEnc) {
    values.encryptedRefreshToken = refreshEnc.ciphertext;
    values.refreshTokenIv = refreshEnc.iv;
    values.refreshTokenTag = refreshEnc.authTag;
  }

  if (existing) {
    await db.update(oauthTokens).set(values).where(eq(oauthTokens.userId, userId));
  } else {
    await db.insert(oauthTokens).values(values);
  }

  const hasCalendarScope = (values.scope || '').includes('calendar');
  if (hasCalendarScope) {
    await db
      .update(teachers)
      .set({ calendarConnected: true, updatedAt: new Date() })
      .where(eq(teachers.userId, userId));
    await db
      .update(students)
      .set({ calendarConnected: true, updatedAt: new Date() })
      .where(eq(students.userId, userId));
  }
}

/**
 * Fetches live events from a user's primary Google Calendar (shared by Faculty & Students).
 * Automatically refreshes expired access tokens using the stored encrypted refresh token.
 */
export async function fetchGoogleCalendarEvents(userId, { timeMin, timeMax } = {}) {
  const tokenRow = await db.query.oauthTokens.findFirst({
    where: eq(oauthTokens.userId, userId),
  });

  if (!tokenRow) {
    const err = new Error('Google Calendar is not connected. Authorize Calendar access first.');
    err.statusCode = 400;
    throw err;
  }

  let accessToken = decryptAESGCM(
    {
      ciphertext: tokenRow.encryptedAccessToken,
      iv: tokenRow.accessTokenIv,
      authTag: tokenRow.accessTokenTag,
    },
    env.OAUTH_TOKEN_ENCRYPTION_KEY
  );

  const isExpired = tokenRow.expiresAt && new Date(tokenRow.expiresAt).getTime() <= Date.now() + 60_000;
  if (isExpired && tokenRow.encryptedRefreshToken) {
    const refreshToken = decryptAESGCM(
      {
        ciphertext: tokenRow.encryptedRefreshToken,
        iv: tokenRow.refreshTokenIv,
        authTag: tokenRow.refreshTokenTag,
      },
      env.OAUTH_TOKEN_ENCRYPTION_KEY
    );
    const client = createOAuthClient();
    client.setCredentials({ refresh_token: refreshToken });
    const { credentials } = await client.refreshAccessToken();
    accessToken = credentials.access_token;
    await storeEncryptedOAuthTokens(userId, credentials);
  }

  const startIso = timeMin || new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const endIso = timeMax || new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();

  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
  url.searchParams.set('singleEvents', 'true');
  url.searchParams.set('orderBy', 'startTime');
  url.searchParams.set('timeMin', startIso);
  url.searchParams.set('timeMax', endIso);
  url.searchParams.set('maxResults', '250');

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    const errBody = await response.text();
    const err = new Error(`Google Calendar API error (${response.status}): ${errBody}`);
    err.statusCode = response.status === 401 ? 401 : 502;
    throw err;
  }

  const data = await response.json();
  return (data.items || [])
    .filter((item) => item.status !== 'cancelled' && (item.start?.dateTime || item.start?.date))
    .map((item) => ({
      googleEventId: item.id,
      summary: item.summary || 'Untitled Event',
      description: item.description || null,
      location: item.location || null,
      isAllDay: Boolean(item.start?.date && !item.start?.dateTime),
      htmlLink: item.htmlLink || null,
      startTime: new Date(item.start.dateTime || item.start.date),
      endTime: new Date(
        item.end?.dateTime || item.end?.date || item.start.dateTime || item.start.date
      ),
    }));
}

export const fetchTeacherGoogleCalendarEvents = fetchGoogleCalendarEvents;
