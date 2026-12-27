/**
 * @fileoverview Authentication & Role-Based Access Control (RBAC) middleware.
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { verifyAppToken } from '../services/cryptoService.js';

/**
 * Verifies the Bearer JWT and attaches `req.user` from PostgreSQL.
 */
export async function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  try {
    // Verify the JWT and extract the payload : payload contains the subject (user ID) and other claims.
    const payload = await verifyAppToken(token);
    const user = await db.query.users.findFirst({
      where: eq(users.id, payload.sub),
    });

    if (!user || !user.isActive) {
      return res.status(401).json({ error: 'Account is inactive or not found' });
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
