/**
 * @fileoverview Mandatory Live GPS & Mock-Location Anti-Spoof Helper.
 */
import * as Location from 'expo-location';

export interface LiveGpsFix {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  isMocked: boolean;
  capturedAt: number;
}

function toFix(loc: Location.LocationObject): LiveGpsFix {
  const isMocked = Boolean(loc.mocked);
  if (isMocked) {
    throw new Error(
      'Mock or spoofed GPS location detected. Disable mock location apps to mark attendance.'
    );
  }
  return {
    latitude: loc.coords.latitude,
    longitude: loc.coords.longitude,
    accuracyMeters: loc.coords.accuracy ?? 50,
    isMocked: false,
    capturedAt: Math.round(loc.timestamp || Date.now()),
  };
}

export async function ensureLocationPermissionAsync(): Promise<boolean> {
  const existing = await Location.getForegroundPermissionsAsync();
  if (existing.granted) return true;
  const req = await Location.requestForegroundPermissionsAsync();
  return req.granted;
}

export async function getLiveGpsFixAsync(): Promise<LiveGpsFix> {
  const granted = await ensureLocationPermissionAsync();
  if (!granted) {
    throw new Error('Location permission is mandatory to verify campus proximity.');
  }

  const loc = await Location.getCurrentPositionAsync({
    accuracy: Location.Accuracy.High,
  });
  return toFix(loc);
}

export async function startGpsWatcherAsync(
  onFix: (fix: LiveGpsFix) => void,
  onMockOrError: (message: string) => void
): Promise<Location.LocationSubscription | null> {
  const granted = await ensureLocationPermissionAsync();
  if (!granted) {
    onMockOrError('Location permission is required to verify campus proximity.');
    return null;
  }

  return Location.watchPositionAsync(
    {
      accuracy: Location.Accuracy.High,
      timeInterval: 2000,
      distanceInterval: 3,
    },
    (loc) => {
      try {
        onFix(toFix(loc));
      } catch (err) {
        onMockOrError(err instanceof Error ? err.message : 'Mock location detected.');
      }
    }
  );
}
