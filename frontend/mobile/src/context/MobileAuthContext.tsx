import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { mobileFetch, getAuthToken, setAuthToken } from '@/services/api';
import {
  getLocalPublicKeyFingerprint,
  getRegisteredDeviceId,
  saveRegisteredDeviceId,
} from '@/services/deviceCrypto';

export interface MobileUser {
  id: string;
  email: string;
  role: string;
  fullName: string;
  registrationCompleted: boolean;
}

export interface MobileStudentProfile {
  rollNumber: string;
  batchId: string;
  batch: { id: string; code: string; name: string; program: string };
  biometricConsentGiven: boolean;
  alternativeVerificationMode: boolean;
  faceEnrolled: boolean;
}

export interface MobileActiveDevice {
  id: string;
  deviceName: string;
  platform: string;
  keyAlgorithm: string;
  publicKeyFingerprint?: string;
  status: string;
}

export interface MobileMlSettings {
  mlVerificationEnabled: boolean;
  mlSelfTrainingEnabled: boolean;
  rotatingQrRequired: boolean;
  geofenceRequired: boolean;
  ultrasonicRequired: boolean;
  campusConfigured: boolean;
}

interface MobileAuthContextValue {
  user: MobileUser | null;
  profile: MobileStudentProfile | null;
  activeDevice: MobileActiveDevice | null;
  mlSettings: MobileMlSettings;
  localDeviceId: string | null;
  deviceBoundHere: boolean;
  loading: boolean;
  refresh: () => Promise<void>;
  signInWithGoogleIdToken: (idToken: string) => Promise<{ requiresRegistration: boolean }>;
  completeExternalLogin: (token: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const MobileAuthContext = createContext<MobileAuthContextValue | null>(null);

export function MobileAuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<MobileUser | null>(null);
  const [profile, setProfile] = useState<MobileStudentProfile | null>(null);
  const [activeDevice, setActiveDevice] = useState<MobileActiveDevice | null>(null);
  const [mlSettings, setMlSettings] = useState<MobileMlSettings>({
    mlVerificationEnabled: false,
    mlSelfTrainingEnabled: false,
    rotatingQrRequired: true,
    geofenceRequired: true,
    ultrasonicRequired: true,
    campusConfigured: false,
  });
  const [localDeviceId, setLocalDeviceId] = useState<string | null>(null);
  const [deviceBoundHere, setDeviceBoundHere] = useState<boolean>(false);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const token = await getAuthToken();
      const storedDevId = await getRegisteredDeviceId();
      const localFp = await getLocalPublicKeyFingerprint();
      setLocalDeviceId(storedDevId);

      if (!token) {
        setUser(null);
        setProfile(null);
        setActiveDevice(null);
        setDeviceBoundHere(false);
        return;
      }

      const res = await mobileFetch<{
        user: MobileUser;
        profile: MobileStudentProfile | null;
        activeDevice: MobileActiveDevice | null;
        settings?: MobileMlSettings;
      }>('/api/v1/auth/me');

      setUser(res.user);
      setProfile(res.profile);
      setActiveDevice(res.activeDevice);
      setMlSettings(
        res.settings || {
          mlVerificationEnabled: false,
          mlSelfTrainingEnabled: false,
          rotatingQrRequired: true,
          geofenceRequired: true,
          ultrasonicRequired: true,
          campusConfigured: false,
        }
      );

      // Verify this physical phone actually holds the matching SecureStore Ed25519 private key
      const matchesServerKey = Boolean(
        res.activeDevice &&
          localFp &&
          res.activeDevice.publicKeyFingerprint &&
          localFp === res.activeDevice.publicKeyFingerprint
      );

      if (matchesServerKey && res.activeDevice) {
        if (storedDevId !== res.activeDevice.id) {
          await saveRegisteredDeviceId(res.activeDevice.id);
        }
        setLocalDeviceId(res.activeDevice.id);
        setDeviceBoundHere(true);
      } else {
        setDeviceBoundHere(false);
      }
    } catch {
      await setAuthToken(null);
      setUser(null);
      setProfile(null);
      setActiveDevice(null);
      setDeviceBoundHere(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const signInWithGoogleIdToken = async (idToken: string) => {
    const res = await mobileFetch<{
      token: string;
      user: MobileUser;
      requiresRegistration: boolean;
    }>('/api/v1/auth/google/id-token', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    });

    if (res.user.role !== 'student') {
      throw new Error('The mobile app is exclusively for @pwioi.com students.');
    }

    await setAuthToken(res.token);
    await refresh();
    return { requiresRegistration: res.requiresRegistration };
  };

  const completeExternalLogin = async (token: string) => {
    await setAuthToken(token);
    await refresh();
  };

  const signOut = async () => {
    try {
      await mobileFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // Clear local auth state even if network is unavailable
    }
    await setAuthToken(null);
    setUser(null);
    setProfile(null);
    setActiveDevice(null);
    setMlSettings({
      mlVerificationEnabled: false,
      mlSelfTrainingEnabled: false,
      rotatingQrRequired: true,
      geofenceRequired: true,
      ultrasonicRequired: true,
      campusConfigured: false,
    });
    setDeviceBoundHere(false);
  };

  return (
    <MobileAuthContext.Provider
      value={{
        user,
        profile,
        activeDevice,
        mlSettings,
        localDeviceId,
        deviceBoundHere,
        loading,
        refresh,
        signInWithGoogleIdToken,
        completeExternalLogin,
        signOut,
      }}
    >
      {children}
    </MobileAuthContext.Provider>
  );
}

export function useMobileAuth() {
  const ctx = useContext(MobileAuthContext);
  if (!ctx) throw new Error('useMobileAuth must be used inside MobileAuthProvider');
  return ctx;
}
