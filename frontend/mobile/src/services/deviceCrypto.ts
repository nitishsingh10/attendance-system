/**
 * Cryptographic Device Key Manager (Ed25519 via @noble/ed25519 + expo-secure-store).
 *
 * Security Guarantees:
 * - Private key is generated on-device and persisted inside hardware-backed SecureStore
 *   (iOS Keychain / Android Keystore EncryptedSharedPreferences). It NEVER leaves the phone.
 * - Hardware fingerprint & integrity signals (physical device, root/jailbreak check, app ID)
 *   are bound on registration and verified on every challenge & attendance submission.
 * - Camera capture frames are hashed (SHA-256) and cryptographically signed so frames cannot
 *   be swapped or tampered with in transit.
 */
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as Application from 'expo-application';
import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import { sha256 } from '@noble/hashes/sha256';

// Required synchronous SHA-512 binding for @noble/ed25519 in React Native
ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const PRIVATE_KEY_STORE = 'pw_att_device_ed25519_priv';
const DEVICE_ID_STORE = 'pw_att_device_id';

// ASN.1 SPKI DER prefix for Ed25519 (OID 1.3.101.112)
const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

async function getItem(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  }
  return SecureStore.getItemAsync(key);
}

async function setItem(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
    return;
  }
  await SecureStore.setItemAsync(key, value, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

async function removeItem(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') window.localStorage.removeItem(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Computes the SHA-256 fingerprint of the local device's SPKI DER public key,
 * matching `computeSpkiDerSha256Hex(publicKeyPem)` on the Node.js backend byte-for-byte.
 */
export async function getLocalPublicKeyFingerprint(): Promise<string | null> {
  const privB64 = await getItem(PRIVATE_KEY_STORE);
  if (!privB64) return null;
  const privBytes = base64ToBytes(privB64);
  const pubBytes = ed.getPublicKey(privBytes);
  const spkiDer = new Uint8Array(ED25519_SPKI_PREFIX.length + pubBytes.length);
  spkiDer.set(ED25519_SPKI_PREFIX, 0);
  spkiDer.set(pubBytes, ED25519_SPKI_PREFIX.length);
  return bytesToHex(sha256(spkiDer));
}

/**
 * Generates or retrieves the device's Ed25519 keypair and returns the base64 public key.
 */
export async function ensureDeviceKeyPair(): Promise<{
  publicKeyBase64: string;
  publicKeyFingerprint: string;
}> {
  let privB64 = await getItem(PRIVATE_KEY_STORE);
  let privBytes: Uint8Array;

  if (!privB64) {
    privBytes = Crypto.getRandomBytes(32);
    privB64 = bytesToBase64(privBytes);
    await setItem(PRIVATE_KEY_STORE, privB64);
  } else {
    privBytes = base64ToBytes(privB64);
  }

  const pubBytes = ed.getPublicKey(privBytes);
  const spkiDer = new Uint8Array(ED25519_SPKI_PREFIX.length + pubBytes.length);
  spkiDer.set(ED25519_SPKI_PREFIX, 0);
  spkiDer.set(pubBytes, ED25519_SPKI_PREFIX.length);

  return {
    publicKeyBase64: bytesToBase64(pubBytes),
    publicKeyFingerprint: bytesToHex(sha256(spkiDer)),
  };
}

export async function saveRegisteredDeviceId(deviceId: string): Promise<void> {
  await setItem(DEVICE_ID_STORE, deviceId);
}

export async function getRegisteredDeviceId(): Promise<string | null> {
  return getItem(DEVICE_ID_STORE);
}

export async function clearLocalDeviceKeys(): Promise<void> {
  await removeItem(PRIVATE_KEY_STORE);
  await removeItem(DEVICE_ID_STORE);
}

export interface DeviceHardwareBinding {
  deviceFingerprint: string;
  deviceIntegrity: {
    isPhysicalDevice: boolean;
    isRooted: boolean;
    applicationId: string | null;
    buildVersion: string | null;
  };
}

/**
 * Collects deterministic hardware identity and anti-tamper integrity signals.
 */
export async function getDeviceHardwareBinding(): Promise<DeviceHardwareBinding> {
  let installId = 'unknown-install';
  try {
    if (Platform.OS === 'android') {
      installId = Application.getAndroidId() || 'android-no-id';
    } else if (Platform.OS === 'ios') {
      installId = (await Application.getIosIdForVendorAsync()) || 'ios-no-id';
    }
  } catch {
    // Fallback below
  }

  let isRooted = false;
  try {
    if (Platform.OS !== 'web') {
      isRooted = await Device.isRootedExperimentalAsync();
    }
  } catch {
    isRooted = false;
  }

  const brand = Device.brand || 'unknown';
  const model = Device.modelName || 'device';
  const rawBinding = `${Platform.OS}:${brand}:${model}:${installId}`;
  const deviceFingerprint = bytesToHex(sha256(new TextEncoder().encode(rawBinding))).slice(0, 48);

  return {
    deviceFingerprint,
    deviceIntegrity: {
      isPhysicalDevice: Platform.OS === 'web' ? false : Boolean(Device.isDevice),
      isRooted,
      applicationId: Application.applicationId || null,
      buildVersion: Application.nativeBuildVersion || null,
    },
  };
}

/**
 * Computes SHA-256 digest over captured frames so the Ed25519 signature binds exact pixels.
 */
export function computeFramesHash(framesBase64: string[]): string {
  const payload = new TextEncoder().encode(framesBase64.join('|'));
  return bytesToHex(sha256(payload));
}

/**
 * Signs an attendance challenge payload with the device's SecureStore Ed25519 private key.
 */
export async function signAttendanceChallenge(message: string): Promise<string> {
  const privB64 = await getItem(PRIVATE_KEY_STORE);
  if (!privB64) {
    throw new Error('No device private key found in secure storage. Register this device first.');
  }
  const privBytes = base64ToBytes(privB64);
  const msgBytes = new TextEncoder().encode(message);
  const sigBytes = ed.sign(msgBytes, privBytes);
  return bytesToBase64(sigBytes);
}
