/**
 * @fileoverview Authentication & Student Self-Registration Routes.
 * Supports Google Sign-In (@pwioi.com students, @pw.live teachers, connect@nitishsingh.in admin)
 * and Google OAuth 2.0 Authorization Code flow (including Calendar scope for teachers).
 */
import crypto from 'node:crypto';
import express from 'express';
import { eq, asc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { users, students, teachers, batches, devices, oauthTokens } from '../db/schema.js';
import {
  verifyGoogleIdToken,
  resolveRoleFromEmail,
  buildGoogleAuthUrl,
  exchangeGoogleCode,
  storeEncryptedOAuthTokens,
} from '../services/googleAuthService.js';
import { issueAppToken, computeSpkiDerSha256Hex } from '../services/cryptoService.js';
import {
  authenticate,
  requireRole,
  SESSION_COOKIE_NAME,
  getCookieValue,
} from '../middleware/auth.js';
import { storeMobileAuthCode, consumeMobileAuthCode } from '../services/redisService.js';
import { logAudit } from '../services/auditService.js';
import { getSystemSettings } from '../services/systemSettingsService.js';
import { env, getAllowedGoogleClientIds, isOriginAllowed } from '../config/env.js';

const router = express.Router();
const OAUTH_STATE_COOKIE = 'pw_oauth_state';

function setWebSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: 12 * 60 * 60 * 1000,
  });
}

function clearWebSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
  });
}

function signWebState({ roleHint = null, nonce }) {
  const payload = Buffer.from(
    JSON.stringify({ roleHint, nonce, exp: Date.now() + 10 * 60 * 1000 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', env.JWT_SECRET).update(`web:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyWebState(state, cookieNonce) {
  const [payload, sig] = String(state || '').split('.');
  if (!payload || !sig || !cookieNonce) return null;
  const expected = crypto
    .createHmac('sha256', env.JWT_SECRET)
    .update(`web:${payload}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed.exp || Date.now() > parsed.exp || !parsed.nonce) return null;
  const a = Buffer.from(String(parsed.nonce));
  const b = Buffer.from(String(cookieNonce));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return parsed;
}

/**
 * Shared sign-in processor after Google verifies the user's identity.
 * Enforces strict domain and admin-allowlist rules for teachers.
 */
async function handleVerifiedGoogleProfile({
  profile,
  oauthTokensPayload = null,
  req,
  roleHint = null,
  clientType = 'web',
}) {
  let user = await db.query.users.findFirst({
    where: eq(users.email, profile.email),
  });

  if (user?.googleSub && user.googleSub !== profile.sub) {
    const err = new Error('Google account subject mismatch for this email. Contact Administrator.');
    err.statusCode = 403;
    throw err;
  }

  // Preserve admin-configured teacher role for existing accounts during open test mode
  const isAdminEmail = profile.email === env.ADMIN_EMAIL.toLowerCase().trim();
  const role = isAdminEmail
    ? 'admin'
    : env.ALLOW_OPEN_TEST_ROLES && user
      ? user.role
      : resolveRoleFromEmail(profile.email, { roleHint });

  if (role === 'teacher') {
    if (!user && env.ALLOW_OPEN_TEST_ROLES) {
      // In open testing mode, auto-provision a test teacher row so any account can test faculty workflows
      user = await db.transaction(async (tx) => {
        const [createdUser] = await tx
          .insert(users)
          .values({
            email: profile.email,
            googleSub: profile.sub,
            role: 'teacher',
            fullName: profile.name,
            avatarUrl: profile.picture,
            registrationCompleted: true,
          })
          .returning();

        await tx.insert(teachers).values({
          userId: createdUser.id,
          employeeId: `TEST-FAC-${profile.sub.slice(-6).toUpperCase()}`,
          department: 'Testing Faculty',
          designation: 'Test Instructor',
        });

        return createdUser;
      });
    } else if (!user || user.role !== 'teacher') {
      // Production: Teachers MUST be pre-registered by Admin (connect@nitishsingh.in)
      const err = new Error(
        'Your @pw.live account has not been added by the Administrator yet. Contact connect@nitishsingh.in.'
      );
      err.statusCode = 403;
      throw err;
    }

    if (!user.isActive) {
      const err = new Error('Your teacher account has been deactivated by the Administrator.');
      err.statusCode = 403;
      throw err;
    }

    // Bind Google sub & latest avatar on login
    const [updated] = await db
      .update(users)
      .set({
        googleSub: user.googleSub || profile.sub,
        avatarUrl: profile.picture || user.avatarUrl,
        registrationCompleted: true,
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id))
      .returning();
    user = updated;

    if (oauthTokensPayload) {
      await storeEncryptedOAuthTokens(user.id, oauthTokensPayload);
    }
  } else if (role === 'admin') {
    if (!user) {
      const [created] = await db
        .insert(users)
        .values({
          email: profile.email,
          googleSub: profile.sub,
          role: 'admin',
          fullName: profile.name,
          avatarUrl: profile.picture,
          registrationCompleted: true,
        })
        .returning();
      user = created;
    } else {
      const [updated] = await db
        .update(users)
        .set({
          googleSub: user.googleSub || profile.sub,
          avatarUrl: profile.picture || user.avatarUrl,
          registrationCompleted: true,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id))
        .returning();
      user = updated;
    }
  } else if (role === 'student') {
    // Students self-register: create initial user row with registrationCompleted=false if new
    if (!user) {
      const [created] = await db
        .insert(users)
        .values({
          email: profile.email,
          googleSub: profile.sub,
          role: 'student',
          fullName: profile.name,
          avatarUrl: profile.picture,
          registrationCompleted: false,
        })
        .returning();
      user = created;
    } else if (!user.isActive) {
      const err = new Error('Your student account has been deactivated.');
      err.statusCode = 403;
      throw err;
    } else {
      const [updated] = await db
        .update(users)
        .set({
          googleSub: user.googleSub || profile.sub,
          avatarUrl: profile.picture || user.avatarUrl,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id))
        .returning();
      user = updated;
    }
  }

  const token = await issueAppToken({
    sub: user.id,
    email: user.email,
    role: user.role,
    clientType,
    tokenVersion: user.tokenVersion ?? 1,
  });

  await logAudit({
    actorId: user.id,
    actorRole: user.role,
    action: 'USER_GOOGLE_LOGIN',
    entityType: 'user',
    entityId: user.id,
    metadata: { email: user.email },
    req,
  });

  return {
    token,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      registrationCompleted: user.registrationCompleted,
    },
    requiresRegistration: user.role === 'student' && !user.registrationCompleted,
  };
}

/**
 * GET /api/v1/auth/config
 * Exposes non-secret public OAuth client ID status for frontend initialization.
 */
router.get('/config', async (_req, res, next) => {
  try {
    const clientIds = getAllowedGoogleClientIds();
    const settings = await getSystemSettings();
    res.json({
      googleClientConfigured: clientIds.length > 0,
      googleClientId: clientIds[0] || null,
      allowOpenTestRoles: env.ALLOW_OPEN_TEST_ROLES,
      mlVerificationEnabled: settings.mlVerificationEnabled,
      mlSelfTrainingEnabled: settings.mlSelfTrainingEnabled,
      rotatingQrRequired: settings.rotatingQrRequired,
      geofenceRequired: settings.geofenceRequired,
      ultrasonicRequired: settings.ultrasonicRequired,
      campusConfigured:
        settings.campusLatitude !== null && settings.campusLongitude !== null,
      allowedDomains: {
        student: 'pwioi.com',
        teacher: 'pw.live',
        admin: env.ADMIN_EMAIL,
      },
    });
  } catch (err) {
    next(err);
  }
});

function validateWebRedirectUri(rawRedirect) {
  if (!rawRedirect) return undefined;
  let parsed;
  try {
    parsed = new URL(rawRedirect);
  } catch {
    return null;
  }
  if (
    parsed.pathname !== '/auth/callback' ||
    (!isOriginAllowed(parsed.origin) && rawRedirect !== env.GOOGLE_REDIRECT_URI)
  ) {
    return null;
  }
  return rawRedirect;
}

/**
 * POST /api/v1/auth/google/id-token
 * Authenticates via a Google Sign-In ID token (used by Web GSI button & React Native Google Sign-In).
 */
router.post('/google/id-token', async (req, res, next) => {
  try {
    const clientType = req.headers['x-client-platform'] === 'mobile-app' ? 'mobile' : 'web';
    if (clientType === 'web' && req.headers['x-requested-with'] !== 'pw-web') {
      return res.status(403).json({ error: 'CSRF protection: missing required request header.' });
    }

    const body = z
      .object({
        idToken: z.string().min(10),
        roleHint: z.enum(['student', 'teacher']).optional(),
      })
      .parse(req.body);
    const profile = await verifyGoogleIdToken(body.idToken);
    const result = await handleVerifiedGoogleProfile({
      profile,
      req,
      roleHint: body.roleHint || null,
      clientType,
    });

    if (clientType === 'mobile' && result.user.role !== 'student') {
      return res.status(403).json({
        error: 'Mobile app login is exclusively for @pwioi.com students.',
      });
    }

    if (clientType === 'web') {
      setWebSessionCookie(res, result.token);
      return res.json({ user: result.user, requiresRegistration: result.requiresRegistration });
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/auth/google/url
 * Generates a Google OAuth 2.0 Authorization Code URL with CSRF state protection.
 * Teachers pass ?includeCalendar=true to grant read-only Google Calendar permissions.
 */
router.get('/google/url', (req, res, next) => {
  try {
    const includeCalendar = req.query.includeCalendar === 'true';
    const rawRoleHint =
      req.query.roleHint === 'teacher' || req.query.state === 'teacher'
        ? 'teacher'
        : req.query.roleHint === 'student' || req.query.state === 'student'
          ? 'student'
          : null;
    const rawRedirect =
      typeof req.query.redirectUri === 'string' ? req.query.redirectUri.trim() : undefined;
    const redirectUri = rawRedirect ? validateWebRedirectUri(rawRedirect) : undefined;
    if (redirectUri === null) {
      return res.status(400).json({ error: 'Invalid redirectUri origin or path.' });
    }
    const csrfNonce = crypto.randomBytes(24).toString('base64url');
    const state = signWebState({ roleHint: rawRoleHint, nonce: csrfNonce });

    res.cookie(OAUTH_STATE_COOKIE, csrfNonce, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/api/v1/auth/google/code',
      maxAge: 10 * 60 * 1000,
    });

    const url = buildGoogleAuthUrl({ includeCalendarScope: includeCalendar, state, redirectUri });
    res.json({ url });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/auth/google/code
 * Exchanges an OAuth 2.0 authorization code for an HttpOnly session cookie + encrypted Calendar OAuth tokens.
 */
router.post('/google/code', async (req, res, next) => {
  try {
    const body = z
      .object({
        code: z.string().min(5),
        state: z.string().min(10),
        redirectUri: z.string().url().optional(),
        roleHint: z.enum(['student', 'teacher']).optional(),
      })
      .parse(req.body);

    const cookieNonce = getCookieValue(req, OAUTH_STATE_COOKIE);
    const verifiedState = verifyWebState(body.state, cookieNonce);
    res.clearCookie(OAUTH_STATE_COOKIE, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/api/v1/auth/google/code',
    });
    if (!verifiedState) {
      return res.status(403).json({ error: 'Invalid or expired OAuth CSRF state. Please retry sign-in.' });
    }

    const validatedRedirectUri = body.redirectUri
      ? validateWebRedirectUri(body.redirectUri)
      : undefined;
    if (validatedRedirectUri === null) {
      return res.status(400).json({ error: 'Invalid redirectUri origin or path.' });
    }

    const { profile, tokens } = await exchangeGoogleCode(body.code, validatedRedirectUri);
    const result = await handleVerifiedGoogleProfile({
      profile,
      oauthTokensPayload: tokens,
      req,
      roleHint: verifiedState.roleHint || body.roleHint || null,
      clientType: 'web',
    });
    setWebSessionCookie(res, result.token);
    res.json({ user: result.user, requiresRegistration: result.requiresRegistration });
  } catch (err) {
    next(err);
  }
});

export function isValidMobileReturnUrl(
  returnUrl,
  { allowDevSchemes = env.NODE_ENV !== 'production' } = {}
) {
  if (!returnUrl || typeof returnUrl !== 'string') return false;
  try {
    const parsed = new URL(returnUrl);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === 'pwatt:') return parsed.host === 'auth-callback';
    if (allowDevSchemes && parsed.protocol === 'exp:') return true;
    if (
      allowDevSchemes &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function signMobileState({ returnUrl, codeChallenge }) {
  const payload = Buffer.from(
    JSON.stringify({ returnUrl, codeChallenge, exp: Date.now() + 5 * 60 * 1000 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', env.JWT_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyMobileState(state) {
  const [payload, sig] = String(state || '').split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', env.JWT_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed.exp || Date.now() > parsed.exp) return null;
  if (!isValidMobileReturnUrl(parsed.returnUrl)) return null;
  if (!parsed.codeChallenge || typeof parsed.codeChallenge !== 'string') return null;
  return { returnUrl: parsed.returnUrl, codeChallenge: parsed.codeChallenge };
}

/**
 * GET /api/v1/auth/google/mobile-start
 * Relays Google OAuth through the Web OAuth Client with PKCE S256 binding.
 * Defaults `includeCalendar` to false so students only grant Calendar access if explicitly requested.
 */
router.get('/google/mobile-start', (req, res, next) => {
  try {
    const returnUrl = typeof req.query.returnUrl === 'string' ? req.query.returnUrl : '';
    if (!isValidMobileReturnUrl(returnUrl)) {
      return res.status(400).json({ error: 'Invalid mobile returnUrl scheme.' });
    }
    const codeChallenge =
      typeof req.query.codeChallenge === 'string' ? req.query.codeChallenge.trim() : '';
    const method = req.query.codeChallengeMethod || 'S256';
    if (method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      return res.status(400).json({ error: 'Valid PKCE S256 codeChallenge is required.' });
    }

    const includeCalendar = req.query.includeCalendar === 'true';
    const callbackUri = `${env.PUBLIC_API_URL.replace(/\/$/, '')}/api/v1/auth/google/mobile-callback`;
    const state = signMobileState({ returnUrl, codeChallenge });
    const googleUrl = buildGoogleAuthUrl({
      includeCalendarScope: includeCalendar,
      state,
      redirectUri: callbackUri,
    });
    res.redirect(googleUrl);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/auth/google/mobile-callback
 * Receives the Google OAuth code, verifies @pwioi.com student identity, mints a single-use
 * PKCE-bound exchange code (never placing the JWT in the redirect URL), and redirects back.
 */
router.get('/google/mobile-callback', async (req, res) => {
  const verifiedState = verifyMobileState(req.query.state);
  if (!verifiedState) {
    return res.status(400).send('Invalid or expired OAuth state.');
  }

  const target = new URL(verifiedState.returnUrl);
  try {
    if (req.query.error) {
      target.searchParams.set('error', String(req.query.error));
      return res.redirect(target.toString());
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const callbackUri = `${env.PUBLIC_API_URL.replace(/\/$/, '')}/api/v1/auth/google/mobile-callback`;
    const { profile, tokens } = await exchangeGoogleCode(code, callbackUri);
    const result = await handleVerifiedGoogleProfile({
      profile,
      oauthTokensPayload: tokens,
      req,
      clientType: 'mobile',
    });
    if (result.user.role !== 'student') {
      target.searchParams.set('error', 'Mobile app login is exclusively for @pwioi.com students.');
      return res.redirect(target.toString());
    }

    const authCode = crypto.randomBytes(32).toString('base64url');
    await storeMobileAuthCode({
      code: authCode,
      token: result.token,
      user: result.user,
      requiresRegistration: result.requiresRegistration,
      codeChallenge: verifiedState.codeChallenge,
    });

    target.searchParams.set('code', authCode);
    target.searchParams.set('requiresRegistration', String(result.requiresRegistration));
    return res.redirect(target.toString());
  } catch (err) {
    target.searchParams.set('error', err instanceof Error ? err.message : 'Google sign-in failed');
    return res.redirect(target.toString());
  }
});

/**
 * POST /api/v1/auth/mobile/exchange
 * Exchanges a single-use mobile OAuth code + PKCE codeVerifier for the app JWT.
 */
router.post('/mobile/exchange', async (req, res, next) => {
  try {
    const body = z
      .object({
        code: z.string().min(16).max(128),
        codeVerifier: z.string().min(43).max(128),
      })
      .parse(req.body);

    const record = await consumeMobileAuthCode(body.code);
    if (!record) {
      return res.status(401).json({ error: 'Invalid or expired mobile authorization code.' });
    }

    const computedChallenge = crypto
      .createHash('sha256')
      .update(body.codeVerifier)
      .digest('base64url');
    const a = Buffer.from(computedChallenge, 'utf8');
    const b = Buffer.from(String(record.codeChallenge), 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(403).json({ error: 'PKCE code verifier mismatch.' });
    }

    res.json({
      token: record.token,
      user: record.user,
      requiresRegistration: record.requiresRegistration,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/auth/logout
 * Clears web session cookie and revokes all active JWTs by incrementing tokenVersion.
 */
router.post('/logout', authenticate, async (req, res, next) => {
  try {
    await db
      .update(users)
      .set({
        tokenVersion: sql`${users.tokenVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, req.user.id));

    clearWebSessionCookie(res);
    await logAudit({
      actorId: req.user.id,
      actorRole: req.user.role,
      action: 'USER_LOGOUT_REVOKED_TOKENS',
      entityType: 'user',
      entityId: req.user.id,
      req,
    });
    res.json({ message: 'Signed out and active sessions revoked.' });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/auth/batches
 * Lists active institutional batches for student self-registration dropdown.
 */
router.get('/batches', authenticate, async (_req, res, next) => {
  try {
    const activeBatches = await db
      .select({
        id: batches.id,
        code: batches.code,
        name: batches.name,
        program: batches.program,
        academicYear: batches.academicYear,
        semester: batches.semester,
      })
      .from(batches)
      .where(eq(batches.isActive, true))
      .orderBy(asc(batches.code));
    res.json({ batches: activeBatches });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/auth/student/register
 * Students (@pwioi.com) verify and submit their own profile data & privacy consent.
 */
router.post('/student/register', authenticate, requireRole('student'), async (req, res, next) => {
  try {
    if (req.user.registrationCompleted) {
      return res.status(409).json({
        error: 'Student registration and batch allocation are already locked. Contact Admin to update.',
        code: 'REGISTRATION_ALREADY_COMPLETED',
      });
    }

    const body = z
      .object({
        fullName: z.string().min(2).max(120),
        rollNumber: z.string().min(2).max(40).trim(),
        batchId: z.string().uuid(),
        phone: z.string().min(7).max(20).optional().nullable(),
        biometricConsentGiven: z.boolean(),
        alternativeVerificationMode: z.boolean().optional().default(false),
      })
      .parse(req.body);

    if (!body.biometricConsentGiven && !body.alternativeVerificationMode) {
      return res.status(400).json({
        error:
          'You must either consent to biometric facial verification or request alternative manual verification.',
      });
    }

    const batch = await db.query.batches.findFirst({
      where: eq(batches.id, body.batchId),
    });
    if (!batch || !batch.isActive) {
      return res.status(400).json({ error: 'Selected batch does not exist or is inactive.' });
    }

    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({
          fullName: body.fullName.trim(),
          registrationCompleted: true,
          updatedAt: now,
        })
        .where(eq(users.id, req.user.id));

      const existingStudent = await tx.query.students.findFirst({
        where: eq(students.userId, req.user.id),
      });

      const existingToken = await tx.query.oauthTokens.findFirst({
        where: eq(oauthTokens.userId, req.user.id),
      });
      const hasCalScope = Boolean((existingToken?.scope || '').includes('calendar'));

      const studentValues = {
        userId: req.user.id,
        rollNumber: body.rollNumber.toUpperCase(),
        batchId: body.batchId,
        phone: body.phone || null,
        biometricConsentGiven: body.biometricConsentGiven,
        biometricConsentAt: body.biometricConsentGiven ? now : null,
        alternativeVerificationMode: body.alternativeVerificationMode,
        calendarConnected: existingStudent?.calendarConnected || hasCalScope,
        verifiedAt: now,
        updatedAt: now,
      };

      if (existingStudent) {
        await tx.update(students).set(studentValues).where(eq(students.userId, req.user.id));
      } else {
        await tx.insert(students).values(studentValues);
      }
    });

    await logAudit({
      actorId: req.user.id,
      actorRole: 'student',
      action: 'STUDENT_SELF_REGISTERED',
      entityType: 'student',
      entityId: req.user.id,
      metadata: {
        rollNumber: body.rollNumber.toUpperCase(),
        batchId: body.batchId,
        biometricConsentGiven: body.biometricConsentGiven,
      },
      req,
    });

    res.json({
      message: 'Student registration and verification completed.',
      registrationCompleted: true,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/auth/me
 * Returns the authenticated user's profile, role details, and registered device status.
 */
router.get('/me', authenticate, async (req, res, next) => {
  try {
    let profile = null;
    let activeDevice = null;

    if (req.user.role === 'student') {
      const studentRow = await db.query.students.findFirst({
        where: eq(students.userId, req.user.id),
      });
      if (studentRow) {
        const batch = await db.query.batches.findFirst({
          where: eq(batches.id, studentRow.batchId),
        });
        profile = { ...studentRow, batch };
      }
      const allDevices = await db.query.devices.findMany({
        where: eq(devices.studentId, req.user.id),
      });
      activeDevice = allDevices.find((d) => d.status === 'active') || null;
    } else if (req.user.role === 'teacher') {
      profile = await db.query.teachers.findFirst({
        where: eq(teachers.userId, req.user.id),
      });
    }

    const settings = await getSystemSettings();

    res.json({
      user: {
        id: req.user.id,
        email: req.user.email,
        role: req.user.role,
        fullName: req.user.fullName,
        avatarUrl: req.user.avatarUrl,
        registrationCompleted: req.user.registrationCompleted,
      },
      profile,
      settings: {
        mlVerificationEnabled: settings.mlVerificationEnabled,
        mlSelfTrainingEnabled: settings.mlSelfTrainingEnabled,
        rotatingQrRequired: settings.rotatingQrRequired,
        geofenceRequired: settings.geofenceRequired,
        ultrasonicRequired: settings.ultrasonicRequired,
        campusConfigured:
          settings.campusLatitude !== null && settings.campusLongitude !== null,
      },
      activeDevice: activeDevice
        ? {
            id: activeDevice.id,
            deviceName: activeDevice.deviceName,
            platform: activeDevice.platform,
            keyAlgorithm: activeDevice.keyAlgorithm,
            publicKeyFingerprint: computeSpkiDerSha256Hex(activeDevice.publicKeyPem),
            status: activeDevice.status,
            registeredAt: activeDevice.registeredAt,
          }
        : null,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
