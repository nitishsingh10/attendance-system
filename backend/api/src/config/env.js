/**
 * @fileoverview Centralized environment configuration loader and validator.
 * Fails fast on missing critical configuration in production while providing
 * safe local defaults for development infrastructure (PostgreSQL, Redis, ML service).
 */
import 'dotenv/config';
import { z } from 'zod';

// Define the expected environment variables and their validation rules
// zod schema ensures type safety and runtime validation.
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_ORIGIN: z.string().default('http://localhost:3000'),
  PUBLIC_API_URL: z.string().default('http://localhost:4000'),

  // Exclusive administrator Google email address
  ADMIN_EMAIL: z.string().email().default('connect@nitishsingh.in'),
  // Testing-phase toggle: allows any Google account to sign in as student or teacher
  ALLOW_OPEN_TEST_ROLES: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'), //transform method converts string to boolean

  // PostgreSQL & Redis connections
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://nitish@localhost:5432/pw_attendance_db'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),

  // Google OAuth 2.0 configuration (required for live Google Sign-In & Calendar API)
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_REDIRECT_URI: z.string().default('http://localhost:3000/auth/callback'),
  GOOGLE_EXTRA_CLIENT_IDS: z.string().default(''),

  // Cryptographic secrets (32-byte / 64-hex-char keys for AES-256-GCM & HMAC/JWT)
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  QR_SIGNING_SECRET: z.string().min(32, 'QR_SIGNING_SECRET must be at least 32 characters'),
  BIOMETRIC_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'BIOMETRIC_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)'),
  OAUTH_TOKEN_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'OAUTH_TOKEN_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)'),

  // Internal FastAPI ML Service
  ML_SERVICE_URL: z.string().url().default('http://127.0.0.1:8000'),
  ML_INTERNAL_SECRET: z.string().min(16, 'ML_INTERNAL_SECRET must be at least 16 characters'),

  // Dynamic QR & Biometric Policy Settings
  QR_KEY_ROTATION_SECONDS: z.coerce.number().int().min(3).max(60).default(10),
  CHALLENGE_TTL_SECONDS: z.coerce.number().int().min(10).max(120).default(30),
  BIOMETRIC_RETENTION_DAYS: z.coerce.number().int().min(30).max(1825).default(365),
  EVIDENCE_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(72),
});

// Parse and validate the environment variables against the schema
const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

/** @type {z.infer<typeof envSchema>} */
export const env = parsed.data;

/**
 * Returns all valid Google OAuth Client IDs (Web + iOS + Android) allowed to issue ID tokens.
 * @returns {string[]}
 */
// it is used to validate the `aud` claim in Google ID tokens, ensuring that only tokens issued for the configured client IDs are accepted.
export function getAllowedGoogleClientIds() {
  const ids = [env.GOOGLE_CLIENT_ID, ...env.GOOGLE_EXTRA_CLIENT_IDS.split(',')]
    .map((id) => id.trim())
    .filter((id) => id.length > 0 && !id.startsWith('your-google-oauth'));
  return [...new Set(ids)];
}
