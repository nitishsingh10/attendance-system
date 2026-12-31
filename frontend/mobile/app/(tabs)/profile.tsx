import React, { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Platform,
  Alert,
  Modal,
  TextInput,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Device from 'expo-device';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';
import {
  ensureDeviceKeyPair,
  getDeviceHardwareBinding,
  saveRegisteredDeviceId,
} from '@/services/deviceCrypto';
import { useMobileAuth } from '@/context/MobileAuthContext';

export default function MobileProfileScreen() {
  const { user, profile, activeDevice, mlSettings, deviceBoundHere, refresh, signOut } =
    useMobileAuth();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetReason, setResetReason] = useState('');

  const registerDevice = async () => {
    setBusy(true);
    try {
      const hardware = await getDeviceHardwareBinding();
      if (hardware.deviceIntegrity.isRooted) {
        Alert.alert(
          'Security Block',
          'Rooted or jailbroken devices cannot be registered for attendance.'
        );
        return;
      }
      if (!hardware.deviceIntegrity.isPhysicalDevice) {
        Alert.alert('Security Block', 'Emulators cannot be registered as attendance devices.');
        return;
      }

      const { publicKeyBase64 } = await ensureDeviceKeyPair();
      const res = await mobileFetch<{ device: { id: string } }>('/api/v1/student/device/register', {
        method: 'POST',
        body: JSON.stringify({
          deviceFingerprint: hardware.deviceFingerprint,
          deviceName: Device.deviceName || Device.modelName || 'Student Mobile',
          platform: Platform.OS === 'ios' ? 'ios' : 'android',
          osVersion: Device.osVersion || null,
          publicKey: publicKeyBase64,
          keyAlgorithm: 'ed25519',
          deviceIntegrity: hardware.deviceIntegrity,
        }),
      });
      await saveRegisteredDeviceId(res.device.id);
      await refresh();
      Alert.alert('Device Bound', 'Hardware-backed Ed25519 key is now active on this phone.');
    } catch (err) {
      Alert.alert('Registration Failed', err instanceof Error ? err.message : 'Unable to register');
    } finally {
      setBusy(false);
    }
  };

  const submitDeviceReset = async () => {
    if (resetReason.trim().length < 5) {
      Alert.alert('Reason Required', 'Enter at least 5 characters explaining the device change.');
      return;
    }
    setBusy(true);
    try {
      await mobileFetch('/api/v1/student/device/reset-request', {
        method: 'POST',
        body: JSON.stringify({ reason: resetReason.trim() }),
      });
      setResetModalOpen(false);
      setResetReason('');
      Alert.alert('Request Sent', 'Pending Administrator review.');
    } catch (err) {
      Alert.alert('Notice', err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  const withdrawBiometrics = () => {
    Alert.alert(
      'Delete Biometric Template?',
      'This removes your encrypted facial template and switches your account to manual faculty verification.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete Template',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            try {
              await mobileFetch('/api/v1/student/biometrics/withdraw', { method: 'POST' });
              await refresh();
            } catch (err) {
              Alert.alert('Error', err instanceof Error ? err.message : 'Withdrawal failed');
            } finally {
              setBusy(false);
            }
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.title}>Security &amp; Profile</Text>

        {/* Identity Card */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardHeading}>{user?.fullName}</Text>
              <Text style={styles.cardSub}>{user?.email}</Text>
              <Text style={styles.cardSub}>
                {profile?.rollNumber} • {profile?.batch?.code}
              </Text>
            </View>
            <View style={styles.verifiedPill}>
              <Ionicons name="checkmark-circle" size={14} color={Colors.emeraldText} />
              <Text style={styles.verifiedText}>Verified</Text>
            </View>
          </View>
        </View>

        {/* Cryptographic Device Binding Card */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.sectionHeading}>Device Binding</Text>
            <View
              style={[
                styles.statusBadge,
                { backgroundColor: deviceBoundHere ? Colors.emeraldBg : Colors.amberBg },
              ]}
            >
              <Text
                style={[
                  styles.statusText,
                  { color: deviceBoundHere ? Colors.emeraldText : Colors.amberText },
                ]}
              >
                {deviceBoundHere ? 'BOUND HERE' : activeDevice ? 'OTHER DEVICE' : 'UNBOUND'}
              </Text>
            </View>
          </View>

          <Text style={styles.cardSub}>
            {deviceBoundHere
              ? `${activeDevice?.deviceName} • Ed25519 SecureStore`
              : activeDevice
                ? `Bound to "${activeDevice.deviceName}". Request Admin reset to switch phones.`
                : 'Bind this phone to cryptographically sign attendance challenges and camera frames.'}
          </Text>

          {activeDevice?.publicKeyFingerprint && (
            <View style={styles.fpBox}>
              <Text style={styles.fpText}>
                Key ID: {activeDevice.publicKeyFingerprint.slice(0, 16)}...
              </Text>
            </View>
          )}

          {!activeDevice ? (
            <TouchableOpacity style={styles.primaryBtn} disabled={busy} onPress={registerDevice}>
              <Text style={styles.primaryBtnText}>Bind This Device</Text>
            </TouchableOpacity>
          ) : !deviceBoundHere ? (
            <TouchableOpacity
              style={styles.outlineBtn}
              disabled={busy}
              onPress={() => setResetModalOpen(true)}
            >
              <Text style={styles.outlineBtnText}>Request Device Replacement</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {/* Biometrics & Privacy Card */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.sectionHeading}>Facial Biometrics</Text>
            <View
              style={[
                styles.statusBadge,
                { backgroundColor: profile?.faceEnrolled ? Colors.emeraldBg : Colors.slateBadge },
              ]}
            >
              <Text
                style={[
                  styles.statusText,
                  { color: profile?.faceEnrolled ? Colors.emeraldText : Colors.textSecondary },
                ]}
              >
                {profile?.faceEnrolled
                  ? 'ENROLLED'
                  : profile?.alternativeVerificationMode
                    ? 'MANUAL'
                    : mlSettings.mlVerificationEnabled
                      ? 'PENDING'
                      : 'OPTIONAL (ML OFF)'}
              </Text>
            </View>
          </View>

          <Text style={styles.cardSub}>
            {profile?.faceEnrolled
              ? 'AES-256-GCM encrypted embedding stored on server.'
              : mlSettings.mlVerificationEnabled
                ? 'Enroll your face once to verify classroom attendance.'
                : 'Optional while Admin is in Photo Gallery mode. You may still pre-enroll your Day-1 baseline face.'}
          </Text>

          {!profile?.faceEnrolled ? (
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={() => router.push('/enroll-face')}
            >
              <Text style={styles.primaryBtnText}>Enroll Face Now</Text>
            </TouchableOpacity>
          ) : (
            <Text style={[styles.cardSub, { fontStyle: 'italic' }]}>
              Enrollment is locked. Ask an Administrator to reset biometrics if re-enrollment is required.
            </Text>
          )}

          {profile?.faceEnrolled && (
            <TouchableOpacity style={styles.dangerBtn} disabled={busy} onPress={withdrawBiometrics}>
              <Text style={styles.dangerBtnText}>Delete Biometric Template</Text>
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

      {/* Device Replacement Reason Modal */}
      <Modal
        visible={resetModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setResetModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.sectionHeading}>Request Device Replacement</Text>
            <Text style={styles.cardSub}>
              Explain why you need to unbind your previous device (requires Admin approval).
            </Text>
            <TextInput
              style={styles.textArea}
              multiline
              placeholder="e.g., Upgraded to a new phone / old phone damaged"
              value={resetReason}
              onChangeText={setResetReason}
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={[styles.outlineBtn, { flex: 1, marginTop: 0 }]}
                onPress={() => setResetModalOpen(false)}
              >
                <Text style={styles.outlineBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.primaryBtn, { flex: 1, marginTop: 0 }]}
                disabled={busy}
                onPress={submitDeviceReset}
              >
                <Text style={styles.primaryBtnText}>Submit</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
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
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  cardHeading: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary },
  sectionHeading: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
  cardSub: { fontSize: 13, color: Colors.textSecondary, marginTop: 6, lineHeight: 18 },
  verifiedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Colors.emeraldBg,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
  },
  verifiedText: { fontSize: 11, fontWeight: '700', color: Colors.emeraldText },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  statusText: { fontSize: 10, fontWeight: '700' },
  fpBox: {
    marginTop: 10,
    backgroundColor: Colors.slateBadge,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  fpText: { fontSize: 11, fontWeight: '600', color: Colors.textPrimary },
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
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: Colors.surface,
    borderRadius: 18,
    padding: 20,
  },
  textArea: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 12,
    padding: 12,
    minHeight: 88,
    textAlignVertical: 'top',
    fontSize: 13,
  },
  modalBtns: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
