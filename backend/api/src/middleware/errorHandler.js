/**
 * @fileoverview Request context and global Express 5 error handling middleware.
 */
import crypto from 'node:crypto';
import { ZodError } from 'zod';
import { logger } from '../utils/logger.js';

export function attachRequestId(req, res, next) {
  req.requestId = req.headers['x-request-id'] || crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
    requestId: req.requestId,
  });
}

export function globalErrorHandler(err, req, res, _next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: 'Validation failed',
      details: err.flatten().fieldErrors,
      requestId: req.requestId,
    });
  }

  // PostgreSQL unique constraint violation (e.g. duplicate attendance submission or roll number)
  if (err?.code === '23505') {
    return res.status(409).json({
      error: 'Resource conflict: a duplicate record already exists.',
      requestId: req.requestId,
    });
  }

  // PostgreSQL foreign key constraint violation
  if (err?.code === '23503') {
    return res.status(400).json({
      error: 'Referenced resource does not exist.',
      requestId: req.requestId,
    });
  }

  if (err?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Request body exceeds maximum allowed size.',
      requestId: req.requestId,
    });
  }

  const statusCode = err.statusCode || err.status || 500;
  if (statusCode >= 500) {
    logger.error('Unhandled server error', {
      requestId: req.requestId,
      method: req.method,
      path: req.originalUrl,
      error: err.message,
      stack: err.stack,
    });
  }

  res.status(statusCode).json({
    error: statusCode >= 500 ? 'Internal server error' : err.message || 'Request failed',
    ...(err.code && statusCode < 500 ? { code: err.code } : {}),
    requestId: req.requestId,
  });
}
