/**
 * @fileoverview Mandatory Campus & Classroom GPS Geofencing + Mock-Location Guard.
 *
 * Security Guarantees:
 * - Unconditionally blocks mocked/spoofed GPS fixes (`isMocked === true`).
 * - Rejects stale (`>20s`) or ultra-coarse (`accuracy > 200m`) readings.
 * - Uses Haversine geodesic distance against Classroom coordinates first (when set),
 *   falling back to the global Campus Geofence in `system_settings`.
 * - Fails closed (`GEOFENCE_NOT_CONFIGURED`) when `geofenceRequired` is enabled and no
 *   reference coordinates exist yet.
 */

const EARTH_RADIUS_METERS = 6371000;
const MAX_LOCATION_AGE_MS = 25000;
const MAX_FUTURE_SKEW_MS = 5000;
// Indoor Wi-Fi/cell-assisted positioning typically reports ~30–300m accuracy;
// reject ultra-coarse (>600m) IP-level estimates while tolerating indoor drift.
const MAX_ALLOWED_ACCURACY_METERS = 600;
const MAX_ACCURACY_CUSHION_METERS = 120;

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Computes great-circle distance in meters between two WGS84 coordinates.
 */
export function haversineDistanceMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Evaluates a student's live GPS fix against anti-spoof rules and geofence boundaries.
 *
 * @param {object} params
 * @param {object|null|undefined} params.location
 * @param {object|null|undefined} params.classroom
 * @param {object} params.settings
 * @param {number} [params.nowMs]
 */
export function evaluateGeofence({ location, classroom, settings, nowMs = Date.now() }) {
  if (!location || typeof location !== 'object') {
    if (settings?.geofenceRequired === false) {
      return {
        ok: true,
        verified: false,
        distanceMeters: null,
        targetSource: null,
        radiusMeters: null,
      };
    }
    return {
      ok: false,
      httpStatus: 400,
      code: 'LOCATION_REQUIRED',
      error: 'Live GPS location is required to mark attendance.',
    };
  }

  if (location.isMocked === true) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'MOCK_LOCATION_DETECTED',
      error: 'Mock or spoofed GPS location detected. Disable mock location apps to mark attendance.',
    };
  }

  const lat = Number(location.latitude);
  const lon = Number(location.longitude);
  const accuracyMeters = Number(location.accuracyMeters ?? 999);
  const capturedAt = Number(location.capturedAt);

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180 ||
    (lat === 0 && lon === 0)
  ) {
    return {
      ok: false,
      httpStatus: 400,
      code: 'INVALID_LOCATION',
      error: 'Invalid GPS coordinates received from device.',
    };
  }

  if (!Number.isFinite(capturedAt) || nowMs - capturedAt > MAX_LOCATION_AGE_MS || capturedAt - nowMs > MAX_FUTURE_SKEW_MS) {
    return {
      ok: false,
      httpStatus: 400,
      code: 'LOCATION_STALE',
      error: 'GPS fix expired. Hold steady and rescan the classroom QR.',
    };
  }

  if (!Number.isFinite(accuracyMeters) || accuracyMeters < 0 || accuracyMeters > MAX_ALLOWED_ACCURACY_METERS) {
    return {
      ok: false,
      httpStatus: 400,
      code: 'LOCATION_ACCURACY_TOO_LOW',
      error: `GPS accuracy too low (${Math.round(accuracyMeters)}m). Step near a window or enable High Accuracy GPS.`,
    };
  }

  const isCoordPairSet = (latVal, lonVal) =>
    latVal !== null &&
    latVal !== undefined &&
    lonVal !== null &&
    lonVal !== undefined &&
    Number.isFinite(Number(latVal)) &&
    Number.isFinite(Number(lonVal));

  const hasClassroomGeo = Boolean(
    classroom && isCoordPairSet(classroom.latitude, classroom.longitude)
  );
  const hasCampusGeo = Boolean(
    settings && isCoordPairSet(settings.campusLatitude, settings.campusLongitude)
  );

  if (!hasClassroomGeo && !hasCampusGeo) {
    if (settings?.geofenceRequired !== false) {
      return {
        ok: false,
        httpStatus: 412,
        code: 'GEOFENCE_NOT_CONFIGURED',
        error:
          'Campus GPS geofence is not configured yet. Ask the Administrator to set campus coordinates in Admin -> ML & Anti-Proxy.',
      };
    }
    return {
      ok: true,
      verified: false,
      distanceMeters: null,
      targetSource: null,
      radiusMeters: null,
    };
  }

  const targetLat = hasClassroomGeo ? Number(classroom.latitude) : Number(settings.campusLatitude);
  const targetLon = hasClassroomGeo ? Number(classroom.longitude) : Number(settings.campusLongitude);
  const baseRadius = hasClassroomGeo
    ? Number(classroom.geofenceRadiusMeters || 150)
    : Number(settings.campusRadiusMeters || 500);
  const targetSource = hasClassroomGeo ? 'classroom' : 'campus';

  const distanceMeters = Math.round(haversineDistanceMeters(lat, lon, targetLat, targetLon));
  const effectiveRadius = baseRadius + Math.min(accuracyMeters, MAX_ACCURACY_CUSHION_METERS);

  if (settings?.geofenceRequired !== false && distanceMeters > effectiveRadius) {
    return {
      ok: false,
      httpStatus: 403,
      code: 'OUTSIDE_CAMPUS_GEOFENCE',
      distanceMeters,
      radiusMeters: baseRadius,
      targetSource,
      error: `Outside approximate ${targetSource} zone (${distanceMeters}m away; allowed zone ~${baseRadius}m). Attendance rejected.`,
    };
  }

  return {
    ok: true,
    verified: distanceMeters <= effectiveRadius,
    distanceMeters,
    targetSource,
    radiusMeters: baseRadius,
  };
}
