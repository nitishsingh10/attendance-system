/**
 * @fileoverview Express 5 Application wiring security headers, CORS, rate-limiting,
 * health diagnostics, and domain routes.
 */
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { sql } from 'drizzle-orm';
import { env } from './config/env.js';
import { db } from './db/index.js';
import { redis } from './services/redisService.js';
import { checkMlHealth } from './services/mlClientService.js';
import { attachRequestId, notFoundHandler, globalErrorHandler } from './middleware/errorHandler.js';

import authRoutes from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import teacherRoutes from './routes/teacherRoutes.js';
import sessionRoutes from './routes/sessionRoutes.js';
import studentRoutes from './routes/studentRoutes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(attachRequestId);
  app.use(helmet());

  const allowedOrigins = env.APP_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);
  const isOriginAllowed = (origin) => {
    if (!origin) return true; // Mobile native requests & server-to-server
    return allowedOrigins.some((pattern) => {
      if (pattern === '*') return true;
      if (pattern.includes('*')) {
        const regex = new RegExp(
          `^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.]+')}$`
        );
        return regex.test(origin);
      }
      return pattern === origin;
    });
  };

  app.use(
    cors({
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) {
          return callback(null, true);
        }
        return callback(new Error(`Origin ${origin} not allowed by CORS`));
      },
      credentials: true,
    })
  );

  // Larger JSON limit to accommodate base64 camera capture frames for enrollment & verification
  app.use(express.json({ limit: '15mb' }));

  app.use(
    '/api/',
    rateLimit({
      windowMs: 60 * 1000,
      max: 240,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );

  // Stricter per-IP limits on authentication and live challenge minting endpoints
  app.use(
    '/api/v1/auth',
    rateLimit({
      windowMs: 60 * 1000,
      max: 45,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );
  app.use(
    '/api/v1/sessions/:code/challenge',
    rateLimit({
      windowMs: 60 * 1000,
      max: 30,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );

  app.get('/health', async (_req, res) => {
    const checks = { api: 'ok', postgres: 'unknown', redis: 'unknown', mlService: 'unknown' };
    try {
      await db.execute(sql`SELECT 1`);
      checks.postgres = 'ok';
    } catch {
      checks.postgres = 'error';
    }
    try {
      const pong = await redis.ping();
      checks.redis = pong === 'PONG' ? 'ok' : 'error';
    } catch {
      checks.redis = 'error';
    }
    try {
      const ml = await checkMlHealth();
      checks.mlService = ml?.status === 'ok' ? 'ok' : 'degraded';
    } catch {
      checks.mlService = 'unreachable';
    }

    const healthy = checks.postgres === 'ok' && checks.redis === 'ok';
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      checks,
    });
  });

  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/admin', adminRoutes);
  app.use('/api/v1/teacher', teacherRoutes);
  app.use('/api/v1/sessions', sessionRoutes);
  app.use('/api/v1/student', studentRoutes);

  app.use(notFoundHandler);
  app.use(globalErrorHandler);

  return app;
}
