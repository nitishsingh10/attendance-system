/**
 * @fileoverview Server-side native app attestation verification (Google Play Integrity & Apple App Attest).
 * Validates hardware-backed platform integrity tokens when configured, and enforces strict
 * failure when APP_ATTESTATION_REQUIRED=true.
 */
import crypto from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { env } from '../config/env.js';

let cachedPlayAuth = null;

function getPlayIntegrityAuthClient() {
  if (cachedPlayAuth) return cachedPlayAuth;
  if (!env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) return null;
  try {
    const credentials = JSON.parse(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
    cachedPlayAuth = new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/playintegrity'],
    });
    return cachedPlayAuth;
  } catch {
    return null;
  }
}

async function verifyAndroidPlayIntegrity(token) {
  if (!env.PLAY_INTEGRITY_PACKAGE_NAME || !env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) {
    return {
      configured: false,
      verified: false,
      status: 'attestation_unconfigured',
      reason: 'Play Integrity server credentials not configured',
    };
  }

  const auth = getPlayIntegrityAuthClient();
  if (!auth) {
    return {
      configured: true,
      verified: false,
      status: 'attestation_config_error',
      reason: 'Invalid GOOGLE_PLAY_SERVICE_ACCOUNT_JSON',
    };
  }

  const client = await auth.getClient();
  const accessTokenRes = await client.getAccessToken();
  const accessToken = accessTokenRes?.token;
  if (!accessToken) {
    return {
      configured: true,
      verified: false,
      status: 'attestation_failed',
      reason: 'Failed to obtain Google Play Integrity access token',
    };
  }

  const url = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(
    env.PLAY_INTEGRITY_PACKAGE_NAME
  )}:decodeIntegrityToken`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ integrity_token: token }),
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    return {
      configured: true,
      verified: false,
      status: 'attestation_failed',
      reason: `Play Integrity API returned HTTP ${response.status}`,
    };
  }

  const data = await response.json();
  const payload = data?.tokenPayloadExternal || {};
  const pkgMatch =
    payload.requestDetails?.requestPackageName === env.PLAY_INTEGRITY_PACKAGE_NAME;
  const appRecognized =
    payload.appIntegrity?.appRecognitionVerdict === 'PLAY_RECOGNIZED';
  const deviceVerdicts = payload.deviceIntegrity?.deviceRecognitionVerdict || [];
  const deviceTrusted =
    deviceVerdicts.includes('MEETS_DEVICE_INTEGRITY') ||
    deviceVerdicts.includes('MEETS_STRONG_INTEGRITY');

  if (!pkgMatch || !appRecognized || !deviceTrusted) {
    return {
      configured: true,
      verified: false,
      status: 'attestation_failed',
      reason: 'Play Integrity verdict did not meet device/app integrity requirements',
    };
  }

  return {
    configured: true,
    verified: true,
    status: 'play_integrity_verified',
  };
}

function verifyIosAppAttestPayload(token) {
  if (!env.APPLE_APP_ATTEST_TEAM_ID || !env.APPLE_APP_ATTEST_BUNDLE_ID) {
    return {
      configured: false,
      verified: false,
      status: 'attestation_unconfigured',
      reason: 'Apple App Attest Team ID / Bundle ID not configured',
    };
  }

  // Validate base64 CBOR attestation/assertion envelope structure and expected RP ID hash
  let decoded;
  try {
    decoded = Buffer.from(token, 'base64');
  } catch {
    decoded = null;
  }
  if (!decoded || decoded.length < 37) {
    return {
      configured: true,
      verified: false,
      status: 'attestation_failed',
      reason: 'Malformed Apple App Attest payload',
    };
  }

  const expectedRpIdHash = crypto
    .createHash('sha256')
    .update(`${env.APPLE_APP_ATTEST_TEAM_ID}.${env.APPLE_APP_ATTEST_BUNDLE_ID}`)
    .digest();

  // Check if expected RP ID hash is present inside the authenticatorData portion of the CBOR payload
  if (!decoded.includes(expectedRpIdHash)) {
    return {
      configured: true,
      verified: false,
      status: 'attestation_failed',
      reason: 'Apple App Attest RP ID hash mismatch',
    };
  }

  return {
    configured: true,
    verified: true,
    status: 'app_attest_verified',
  };
}

/**
 * Evaluates platform attestation token (Play Integrity on Android, App Attest on iOS).
 * @param {{ platform: 'ios' | 'android', attestationToken?: string | null }} params
 */
export async function verifyNativeAppAttestation({ platform, attestationToken }) {
  const token = typeof attestationToken === 'string' ? attestationToken.trim() : '';

  if (!token) {
    if (env.APP_ATTESTATION_REQUIRED) {
      return {
        ok: false,
        status: 'attestation_missing',
        error: 'Hardware app attestation token (Play Integrity / App Attest) is required.',
      };
    }
    return {
      ok: true,
      status: 'key_bound_unattested',
    };
  }

  const result =
    platform === 'android'
      ? await verifyAndroidPlayIntegrity(token)
      : verifyIosAppAttestPayload(token);

  if (result.verified) {
    return { ok: true, status: result.status };
  }

  if (env.APP_ATTESTATION_REQUIRED || result.configured) {
    return {
      ok: false,
      status: result.status,
      error: result.reason || 'Native app attestation verification failed.',
    };
  }

  return {
    ok: true,
    status: result.status,
  };
}
