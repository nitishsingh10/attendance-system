/**
 * @fileoverview Express 5 Application wiring security headers, CORS, rate-limiting,
 * health diagnostics, and domain routes.
 */
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { sql } from 'drizzle-orm';
import { env } from './config/env.js';
import { db } from './db/index.js';
import { redis } from './services/redisService.js';
import { verifyAppToken } from './services/cryptoService.js';
import { extractAuthToken } from './middleware/auth.js';
import { checkMlHealth } from './services/mlClientService.js';
import { attachRequestId, notFoundHandler, globalErrorHandler } from './middleware/errorHandler.js';

import authRoutes from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import teacherRoutes from './routes/teacherRoutes.js';
import sessionRoutes from './routes/sessionRoutes.js';
import studentRoutes from './routes/studentRoutes.js';

const UPLOAD_ROUTE_RE =
  /^\/api\/v1\/(?:student\/biometrics\/enroll|student\/attendance\/submit|admin\/classrooms\/[^/]+\/references)\/?$/;

function createRedisStore(prefix) {
  return new RedisStore({
    sendCommand: (...args) => redis.call(...args),
    prefix,
  });
}

async function rateLimitKeyByUserOrIp(req) {
  const token = extractAuthToken(req);
  if (token) {
    try {
      const payload = await verifyAppToken(token);
      if (payload?.sub) {
        return `user:${payload.sub}`;
      }
    } catch {
      // Invalid/expired token falls back to IP key
    }
  }
  return `ip:${ipKeyGenerator(req.ip || '127.0.0.1')}`;
}

export function createApp() {
  const app = express();

  app.set('trust proxy', env.TRUST_PROXY);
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

  // Strict 100kb default body limit; upload routes parse larger bodies only after authentication & rate limiting
  const defaultJsonParser = express.json({ limit: '100kb' });
  app.use((req, res, next) => {
    if (req.method === 'POST' && UPLOAD_ROUTE_RE.test(req.path)) {
      return next();
    }
    return defaultJsonParser(req, res, next);
  });

  app.use(
    '/api/',
    rateLimit({
      windowMs: 60 * 1000,
      max: 240,
      keyGenerator: rateLimitKeyByUserOrIp,
      store: createRedisStore('rl:api:'),
      passOnStoreError: true,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );

  // Higher campus-NAT-safe limit for auth endpoints; keyed per user when signed in
  app.use(
    '/api/v1/auth',
    rateLimit({
      windowMs: 60 * 1000,
      max: 600,
      keyGenerator: rateLimitKeyByUserOrIp,
      store: createRedisStore('rl:auth:'),
      passOnStoreError: true,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );
  app.use(
    '/api/v1/sessions/:code/challenge',
    rateLimit({
      windowMs: 60 * 1000,
      max: 30,
      keyGenerator: rateLimitKeyByUserOrIp,
      store: createRedisStore('rl:chal:'),
      passOnStoreError: true,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );
  app.use(
    ['/api/v1/student/attendance/submit', '/api/v1/student/biometrics/enroll'],
    rateLimit({
      windowMs: 60 * 1000,
      max: 20,
      keyGenerator: rateLimitKeyByUserOrIp,
      store: createRedisStore('rl:upload:'),
      passOnStoreError: true,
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
