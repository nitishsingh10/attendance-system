/**
 * Cryptographic Device Key Manager (Ed25519 via @noble/ed25519 + expo-secure-store).
 *
 * Private key is generated on-device and persisted inside hardware-backed SecureStore
 * (iOS Keychain / Android Keystore EncryptedSharedPreferences). It NEVER leaves the phone.
 */
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';

// Required synchronous SHA-512 binding for @noble/ed25519 in React Native
ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const PRIVATE_KEY_STORE = 'pw_att_device_ed25519_priv';
const DEVICE_ID_STORE = 'pw_att_device_id';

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

/**
 * Generates or retrieves the device's Ed25519 keypair and returns the base64 public key.
 */
export async function ensureDeviceKeyPair(): Promise<{ publicKeyBase64: string }> {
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
  return { publicKeyBase64: bytesToBase64(pubBytes) };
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
