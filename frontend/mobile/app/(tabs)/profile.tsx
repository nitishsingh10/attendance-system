import React, { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Platform,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Device from 'expo-device';
import { useRouter } from 'expo-router';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';
import {
  ensureDeviceKeyPair,
  saveRegisteredDeviceId,
} from '@/services/deviceCrypto';
import { useMobileAuth } from '@/context/MobileAuthContext';

export default function MobileProfileScreen() {
  const { user, profile, activeDevice, localDeviceId, refresh, signOut } = useMobileAuth();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const registerDevice = async () => {
    setBusy(true);
    try {
      const { publicKeyBase64 } = await ensureDeviceKeyPair();
      const fingerprint = `${Device.modelName || 'device'}-${Platform.OS}-${Device.osVersion || ''}`;
      const res = await mobileFetch<{ device: { id: string } }>('/api/v1/student/device/register', {
        method: 'POST',
        body: JSON.stringify({
          deviceFingerprint: fingerprint,
          deviceName: Device.deviceName || Device.modelName || 'Student Mobile',
          platform: Platform.OS === 'ios' ? 'ios' : 'android',
          osVersion: Device.osVersion || null,
          publicKey: publicKeyBase64,
          keyAlgorithm: 'ed25519',
        }),
      });
      await saveRegisteredDeviceId(res.device.id);
      await refresh();
      Alert.alert('Device Bound', 'Your hardware-backed Ed25519 device key is now active.');
    } catch (err) {
      Alert.alert('Registration Failed', err instanceof Error ? err.message : 'Unable to register');
    } finally {
      setBusy(false);
    }
  };

  const requestDeviceReset = async () => {
    setBusy(true);
    try {
      await mobileFetch('/api/v1/student/device/reset-request', {
        method: 'POST',
        body: JSON.stringify({
          reason: 'Student requested replacement device approval from mobile app.',
        }),
      });
      Alert.alert('Request Sent', 'Your device reset request is pending Administrator approval.');
    } catch (err) {
      Alert.alert('Notice', err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  const withdrawBiometrics = async () => {
    setBusy(true);
    try {
      await mobileFetch('/api/v1/student/biometrics/withdraw', { method: 'POST' });
      await refresh();
      Alert.alert(
        'Biometrics Deleted',
        'Your facial template was deleted and alternative manual verification was enabled.'
      );
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Withdrawal failed');
    } finally {
      setBusy(false);
    }
  };

  const deviceBoundLocally = Boolean(activeDevice && localDeviceId === activeDevice.id);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.title}>Student Security Profile</Text>

        <View style={styles.card}>
          <Text style={styles.cardHeading}>{user?.fullName}</Text>
          <Text style={styles.cardSub}>{user?.email}</Text>
          <Text style={styles.cardSub}>
            Roll No: {profile?.rollNumber} • Batch: {profile?.batch?.code}
          </Text>
        </View>

        {/* Device Authentication Section */}
        <View style={styles.card}>
          <Text style={styles.sectionHeading}>Cryptographic Device Binding</Text>
          <Text style={styles.cardSub}>
            {deviceBoundLocally
              ? `Active Device: ${activeDevice?.deviceName} (${activeDevice?.keyAlgorithm})`
              : activeDevice
                ? `Account bound to "${activeDevice.deviceName}". Request Admin reset to use this phone.`
                : 'No registered device yet. Bind this phone to sign attendance challenges.'}
          </Text>

          {!activeDevice ? (
            <TouchableOpacity style={styles.primaryBtn} disabled={busy} onPress={registerDevice}>
              <Text style={styles.primaryBtnText}>Register This Device (Ed25519)</Text>
            </TouchableOpacity>
          ) : !deviceBoundLocally ? (
            <TouchableOpacity style={styles.outlineBtn} disabled={busy} onPress={requestDeviceReset}>
              <Text style={styles.outlineBtnText}>Request Admin Device Replacement</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {/* Biometrics Section */}
        <View style={styles.card}>
          <Text style={styles.sectionHeading}>Facial Biometrics &amp; Privacy</Text>
          <Text style={styles.cardSub}>
            Status:{' '}
            {profile?.faceEnrolled
              ? 'Enrolled (AES-256-GCM encrypted)'
              : profile?.alternativeVerificationMode
                ? 'Alternative Manual Verification Mode'
                : 'Not Enrolled'}
          </Text>

          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={() => router.push('/enroll-face')}
          >
            <Text style={styles.primaryBtnText}>
              {profile?.faceEnrolled ? 'Re-Enroll Face' : 'Enroll Face Now'}
            </Text>
          </TouchableOpacity>

          {profile?.faceEnrolled && (
            <TouchableOpacity style={styles.dangerBtn} disabled={busy} onPress={withdrawBiometrics}>
              <Text style={styles.dangerBtnText}>Withdraw Biometric Consent &amp; Delete</Text>
            </TouchableOpacity>
          )}
        </View>

        <TouchableOpacity
          style={styles.outlineBtn}
          onPress={async () => {
            await signOut();
            router.replace('/(auth)/login');
          }}
        >
          <Text style={styles.outlineBtnText}>Sign Out</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: 20, gap: 14 },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  card: {
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 16,
    padding: 16,
  },
  cardHeading: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary },
  sectionHeading: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 },
  cardSub: { fontSize: 13, color: Colors.textSecondary, marginTop: 4, lineHeight: 18 },
  primaryBtn: {
    marginTop: 14,
    backgroundColor: Colors.primaryBlue,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  outlineBtn: {
    marginTop: 12,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  outlineBtnText: { color: Colors.textPrimary, fontSize: 13, fontWeight: '600' },
  dangerBtn: {
    marginTop: 10,
    backgroundColor: Colors.redBg,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  dangerBtnText: { color: Colors.redText, fontSize: 13, fontWeight: '700' },
});
