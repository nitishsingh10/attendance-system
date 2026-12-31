/**
 * @fileoverview Runtime system settings service backed by PostgreSQL (`system_settings`).
 * Allows the Administrator to toggle ML Verification and RL Self-Training dynamically
 * without restarting or redeploying servers.
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { systemSettings } from '../db/schema.js';

export const DEFAULT_SYSTEM_SETTINGS = {
  id: 'global',
  mlVerificationEnabled: false,
  mlSelfTrainingEnabled: false,
  rotatingQrRequired: true,
  geofenceRequired: true,
  ultrasonicRequired: true,
  campusLatitude: null,
  campusLongitude: null,
  campusRadiusMeters: 500,
  faceStrongThreshold: 0.44,
  faceBorderlineThreshold: 0.34,
  faceHardMismatchThreshold: 0.20,
  envContextThreshold: 0.52,
  livenessPassThreshold: 0.60,
};

let cachedSettings = null;
let cachedSettingsAt = 0;
const SETTINGS_CACHE_TTL_MS = 5000;

export function invalidateSystemSettingsCache() {
  cachedSettings = null;
  cachedSettingsAt = 0;
}

/**
 * Loads the global runtime settings row with a 5-second in-memory cache.
 */
export async function getSystemSettings() {
  if (cachedSettings && Date.now() - cachedSettingsAt < SETTINGS_CACHE_TTL_MS) {
    return cachedSettings;
  }

  let row = await db.query.systemSettings.findFirst({
    where: eq(systemSettings.id, 'global'),
  });

  if (!row) {
    const [created] = await db
      .insert(systemSettings)
      .values(DEFAULT_SYSTEM_SETTINGS)
      .onConflictDoNothing()
      .returning();
    row =
      created ||
      (await db.query.systemSettings.findFirst({
        where: eq(systemSettings.id, 'global'),
      }));
  }

  cachedSettings = row;
  cachedSettingsAt = Date.now();
  return row;
}

/**
 * Updates runtime ML verification / self-training settings.
 * Enforces invariant: self-training cannot remain enabled when ML verification is off.
 */
export async function updateSystemSettings(patch, adminUserId) {
  const current = await getSystemSettings();
  const nextVerification =
    patch.mlVerificationEnabled !== undefined
      ? Boolean(patch.mlVerificationEnabled)
      : current.mlVerificationEnabled;
  const nextSelfTraining = nextVerification
    ? patch.mlSelfTrainingEnabled !== undefined
      ? Boolean(patch.mlSelfTrainingEnabled)
      : current.mlSelfTrainingEnabled
    : false;

  const [updated] = await db
    .update(systemSettings)
    .set({
      mlVerificationEnabled: nextVerification,
      mlSelfTrainingEnabled: nextSelfTraining,
      ...(patch.rotatingQrRequired !== undefined
        ? { rotatingQrRequired: Boolean(patch.rotatingQrRequired) }
        : {}),
      ...(patch.geofenceRequired !== undefined
        ? { geofenceRequired: Boolean(patch.geofenceRequired) }
        : {}),
      ...(patch.ultrasonicRequired !== undefined
        ? { ultrasonicRequired: Boolean(patch.ultrasonicRequired) }
        : {}),
      ...(patch.campusLatitude !== undefined
        ? { campusLatitude: patch.campusLatitude }
        : {}),
      ...(patch.campusLongitude !== undefined
        ? { campusLongitude: patch.campusLongitude }
        : {}),
      ...(patch.campusRadiusMeters !== undefined
        ? { campusRadiusMeters: patch.campusRadiusMeters }
        : {}),
      ...(patch.faceStrongThreshold !== undefined
        ? { faceStrongThreshold: patch.faceStrongThreshold }
        : {}),
      ...(patch.faceBorderlineThreshold !== undefined
        ? { faceBorderlineThreshold: patch.faceBorderlineThreshold }
        : {}),
      ...(patch.faceHardMismatchThreshold !== undefined
        ? { faceHardMismatchThreshold: patch.faceHardMismatchThreshold }
        : {}),
      ...(patch.envContextThreshold !== undefined
        ? { envContextThreshold: patch.envContextThreshold }
        : {}),
      ...(patch.livenessPassThreshold !== undefined
        ? { livenessPassThreshold: patch.livenessPassThreshold }
        : {}),
      updatedBy: adminUserId || null,
      updatedAt: new Date(),
    })
    .where(eq(systemSettings.id, 'global'))
    .returning();

  cachedSettings = updated;
  cachedSettingsAt = Date.now();
  return updated;
}
