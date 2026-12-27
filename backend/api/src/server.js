/**
 * @fileoverview HTTP Server entry point. Starts Express 5 server & BullMQ retention worker.
 */
import { env } from './config/env.js';
import { createApp } from './app.js';
import { runMigrations } from './db/migrate.js';
import { startRetentionWorker } from './queues/retentionQueue.js';
import { pool } from './db/index.js';
import { redis } from './services/redisService.js';
import { logger } from './utils/logger.js';

if (process.env.AUTO_MIGRATE === 'true') {
  await runMigrations();
}

const app = createApp();
const worker = startRetentionWorker();

const server = app.listen(env.PORT, () => {
  logger.info('PW Attendance API listening', {
    port: env.PORT,
    env: env.NODE_ENV,
    adminEmail: env.ADMIN_EMAIL,
  });
});

async function shutdown(signal) {
  logger.info('Graceful shutdown initiated', { signal });
  server.close(async () => {
    await worker.close().catch(() => null);
    await redis.quit().catch(() => null);
    await pool.end().catch(() => null);
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
