/**
 * @fileoverview Centralized security and compliance audit logging service.
 */
import { db } from '../db/index.js';
import { auditLogs } from '../db/schema.js';
import { logger } from '../utils/logger.js';

/**
 * Persists an immutable audit log record. Errors are logged without crashing user flows
 * unless caller explicitly awaits strict compliance failure.
 */
export async function logAudit({
  actorId = null,
  actorRole = null,
  action,
  entityType,
  entityId = null,
  metadata = {},
  req = null,
}) {
  try {
    await db.insert(auditLogs).values({
      actorId,
      actorRole,
      action,
      entityType,
      entityId: entityId ? String(entityId) : null,
      metadata,
      ipAddress: req?.ip || req?.headers?.['x-forwarded-for'] || null,
      userAgent: req?.headers?.['user-agent'] || null,
    });
  } catch (err) {
    logger.error('Failed to write audit log', { action, entityType, error: err.message });
  }
}
