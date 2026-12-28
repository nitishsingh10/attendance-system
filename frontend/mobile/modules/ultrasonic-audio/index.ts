import { requireOptionalNativeModule } from 'expo-modules-core';

export interface UltrasonicPcmResult {
  sampleRate: number;
  pcmBase64: string;
}

interface UltrasonicNativeModule {
  requestAudioPermissionAsync(): Promise<boolean>;
  hasAudioPermissionAsync(): Promise<boolean>;
  recordPcmAsync(durationMs: number): Promise<UltrasonicPcmResult>;
}

const NativeModule = requireOptionalNativeModule<UltrasonicNativeModule>('UltrasonicAudio');

export function isUltrasonicNativeAvailable(): boolean {
  return Boolean(NativeModule);
}

export async function requestUltrasonicMicPermissionAsync(): Promise<boolean> {
  if (!NativeModule) return false;
  return NativeModule.requestAudioPermissionAsync();
}

export async function hasUltrasonicMicPermissionAsync(): Promise<boolean> {
  if (!NativeModule) return false;
  return NativeModule.hasAudioPermissionAsync();
}

export async function recordUltrasonicPcmAsync(
  durationMs = 1300
): Promise<UltrasonicPcmResult | null> {
  if (!NativeModule) return null;
  return NativeModule.recordPcmAsync(durationMs);
}
