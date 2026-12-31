/**
 * @fileoverview Authentication & Role-Based Access Control (RBAC) middleware.
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { verifyAppToken } from '../services/cryptoService.js';

export const SESSION_COOKIE_NAME = 'pw_att_session';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Parses a named cookie from the raw Cookie header without external dependencies.
 */
export function getCookieValue(req, name) {
  const cookieHeader = req.headers?.cookie;
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Extracts the application JWT from either Authorization Bearer header (mobile/API)
 * or the HttpOnly session cookie (web).
 */
export function extractAuthToken(req) {
  const authHeader = req.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
    if (!authHeader.startsWith('Bearer ')) return null;
    const bearer = authHeader.slice('Bearer '.length).trim();
    return bearer || null;
  }
  return getCookieValue(req, SESSION_COOKIE_NAME);
}

/**
 * Verifies the Bearer/Cookie JWT, enforces tokenVersion revocation, and attaches `req.user`.
 */
export async function authenticate(req, res, next) {
  const authHeader = req.headers?.authorization;
  const hasAuthHeader = typeof authHeader === 'string' && authHeader.trim().length > 0;
  const token = extractAuthToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  // CSRF guard for cookie-authenticated mutations
  if (!hasAuthHeader && !SAFE_HTTP_METHODS.has(req.method)) {
    if (req.headers['x-requested-with'] !== 'pw-web') {
      return res.status(403).json({ error: 'CSRF protection: missing required request header.' });
    }
  }

  try {
    const payload = await verifyAppToken(token);
    const user = await db.query.users.findFirst({
      where: eq(users.id, payload.sub),
    });

    if (!user || !user.isActive) {
      return res.status(401).json({ error: 'Account is inactive or not found' });
    }

    if ((payload.tv ?? 1) !== user.tokenVersion) {
      return res.status(401).json({ error: 'Session has been revoked. Please sign in again.' });
    }

    req.user = user;
    req.authClientType = payload.clientType === 'mobile' ? 'mobile' : 'web';
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired authentication token' });
  }
}

/**
 * Restricts route access to specific institutional roles.
 * @param {...('admin'|'teacher'|'student')} allowedRoles
 */
export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Forbidden: requires role ${allowedRoles.join(' or ')}`,
      });
    }
    next();
  };
}

/**
 * Ensures student users have completed their self-registration & verification step.
 */
export function requireRegistrationCompleted(req, res, next) {
  if (!req.user?.registrationCompleted) {
    return res.status(403).json({
      error: 'Student registration and verification must be completed before accessing this resource.',
      code: 'REGISTRATION_INCOMPLETE',
    });
  }
  next();
}
