/**
 * @fileoverview Runs committed Drizzle SQL migrations on server startup.
 * Safe and idempotent across container restarts in production and staging.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db } from './index.js';
import { logger } from '../utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, '../../drizzle');

export async function runMigrations() {
  logger.info('Applying PostgreSQL Drizzle migrations', { migrationsFolder });
  await migrate(db, { migrationsFolder });
  logger.info('PostgreSQL migrations up to date');
}
