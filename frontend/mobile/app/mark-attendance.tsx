import React, { useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions, BarcodeScanningResult } from 'expo-camera';
import { useRouter } from 'expo-router';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';
import { signAttendanceChallenge } from '@/services/deviceCrypto';
import { useMobileAuth } from '@/context/MobileAuthContext';

interface ChallengePayload {
  session: {
    id: string;
    sessionPublicCode: string;
    subjectCode: string;
    subjectName: string;
    batchCode: string;
    classroomCode: string | null;
  };
  challenge: {
    challengeId: string;
    sessionId: string;
    nonce: string;
    livenessChallenge: string;
    serverSignature: string;
  };
}

interface SubmissionResult {
  record: {
    status: string;
    riskLevel: string;
    riskFlags: string[];
    signals: {
      faceConfidence: number | null;
      environmentConfidence: number | null;
      livenessScore: number | null;
    };
  };
}

const CHALLENGE_LABELS: Record<string, string> = {
  blink: 'Blink naturally while keeping your classroom behind you',
  turn_left: 'Turn your head slightly left, then back to center',
  turn_right: 'Turn your head slightly right, then back to center',
  smile: 'Smile briefly while keeping the classroom visible behind you',
};

export default function MarkAttendanceScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const { localDeviceId } = useMobileAuth();
  const router = useRouter();

  const [step, setStep] = useState<'scan_qr' | 'capture_biometric' | 'result'>('scan_qr');
  const [scanLock, setScanLock] = useState(false);
  const [challengeData, setChallengeData] = useState<ChallengePayload | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SubmissionResult['record'] | null>(null);

  const handleBarcodeScanned = async (scan: BarcodeScanningResult) => {
    if (scanLock || step !== 'scan_qr') return;
    const raw = scan.data?.trim() || '';
    const match = raw.match(/pwatt:\/\/session\/([A-Za-z0-9_-]+)/);
    if (!match) return;

    const sessionPublicCode = match[1];
    if (!localDeviceId) {
      Alert.alert('Device Not Registered', 'Register your device in Profile first.');
      return;
    }

    setScanLock(true);
    try {
      const payload = await mobileFetch<ChallengePayload>(
        `/api/v1/sessions/${encodeURIComponent(sessionPublicCode)}/challenge`,
        {
          method: 'POST',
          body: JSON.stringify({ deviceId: localDeviceId }),
        }
      );
      setChallengeData(payload);
      setStep('capture_biometric');
    } catch (err) {
      Alert.alert('QR Error', err instanceof Error ? err.message : 'Unable to start challenge', [
        { text: 'Retry Scan', onPress: () => setScanLock(false) },
      ]);
    }
  };

  const captureAndSubmit = async () => {
    if (!cameraRef.current || !challengeData || !localDeviceId) return;
    setSubmitting(true);
    try {
      // Capture 3 frames spaced 450ms apart for active/temporal liveness + classroom background
      const frames: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const photo = await cameraRef.current.takePictureAsync({
          base64: true,
          quality: 0.65,
          shutterSound: false,
        });
        if (photo?.base64) frames.push(photo.base64);
        await new Promise((r) => setTimeout(r, 450));
      }

      const { challenge } = challengeData;
      const signedTimestamp = Math.floor(Date.now() / 1000);
      const messageToSign = `${challenge.challengeId}:${challenge.nonce}:${challenge.sessionId}:${signedTimestamp}`;
      const deviceSignature = await signAttendanceChallenge(messageToSign);

      const res = await mobileFetch<SubmissionResult>('/api/v1/student/attendance/submit', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: challenge.sessionId,
          deviceId: localDeviceId,
          challengeId: challenge.challengeId,
          nonce: challenge.nonce,
          serverSignature: challenge.serverSignature,
          deviceSignature,
          signedTimestamp,
          framesBase64: frames,
        }),
      });

      setResult(res.record);
      setStep('result');
    } catch (err) {
      const e = err as Error & { retryRequired?: boolean };
      Alert.alert(
        e.retryRequired ? 'Capture Unclear — Retry' : 'Submission Failed',
        e.message || 'Please scan the QR again.'
      );
      if (!e.retryRequired) {
        setScanLock(false);
        setStep('scan_qr');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!permission) return <View style={styles.container} />;

  if (!permission.granted) {
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.title}>Camera Access Required</Text>
        <Text style={styles.desc}>
          Camera access is required to scan the classroom QR and verify your live presence.
        </Text>
        <TouchableOpacity style={styles.btn} onPress={requestPermission}>
          <Text style={styles.btnText}>Grant Camera Access</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      {step === 'scan_qr' && (
        <>
          <View style={styles.header}>
            <Text style={styles.title}>Step 1: Scan Classroom QR</Text>
            <Text style={styles.desc}>
              Point your camera at the projected QR code to fetch a short-lived cryptographic
              challenge.
            </Text>
          </View>
          <View style={styles.cameraWrap}>
            <CameraView
              style={styles.camera}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={handleBarcodeScanned}
            />
          </View>
          <TouchableOpacity style={styles.cancelBtn} onPress={() => router.back()}>
            <Text style={styles.cancelText}>Cancel</Text>
          </TouchableOpacity>
        </>
      )}

      {step === 'capture_biometric' && challengeData && (
        <>
          <View style={styles.header}>
            <Text style={styles.title}>
              {challengeData.session.subjectCode} • {challengeData.session.batchCode}
            </Text>
            <View style={styles.promptBanner}>
              <Text style={styles.promptText}>
                Liveness Challenge:{' '}
                {CHALLENGE_LABELS[challengeData.challenge.livenessChallenge] ||
                  challengeData.challenge.livenessChallenge}
              </Text>
            </View>
          </View>

          <View style={styles.cameraWrap}>
            <CameraView ref={cameraRef} style={styles.camera} facing="front" />
          </View>

          <View style={styles.footer}>
            <TouchableOpacity
              style={[styles.btn, submitting && { opacity: 0.6 }]}
              disabled={submitting}
              onPress={captureAndSubmit}
            >
              {submitting ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.btnText}>Verify Face, Room &amp; Submit</Text>
              )}
            </TouchableOpacity>
          </View>
        </>
      )}

      {step === 'result' && result && (
        <View style={styles.resultBox}>
          <Text style={styles.title}>
            Attendance {result.status.toUpperCase()}
          </Text>
          <Text style={styles.desc}>Risk Level: {result.riskLevel.toUpperCase()}</Text>

          <View style={styles.metricsCard}>
            <Text style={styles.metricLine}>
              Face Confidence:{' '}
              {result.signals.faceConfidence !== null
                ? `${(result.signals.faceConfidence * 100).toFixed(1)}%`
                : 'N/A'}
            </Text>
            <Text style={styles.metricLine}>
              Classroom Environment:{' '}
              {result.signals.environmentConfidence !== null
                ? `${(result.signals.environmentConfidence * 100).toFixed(1)}%`
                : 'No classroom ref'}
            </Text>
            <Text style={styles.metricLine}>
              Liveness Score:{' '}
              {result.signals.livenessScore !== null
                ? `${(result.signals.livenessScore * 100).toFixed(1)}%`
                : 'N/A'}
            </Text>
          </View>

          <TouchableOpacity style={styles.btn} onPress={() => router.replace('/(tabs)/home')}>
            <Text style={styles.btnText}>Done</Text>
          </TouchableOpacity>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background, padding: 20 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: Colors.background },
  header: { marginBottom: 14 },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  desc: { marginTop: 6, fontSize: 13, color: Colors.textSecondary, lineHeight: 19 },
  promptBanner: {
    marginTop: 10,
    backgroundColor: Colors.heroNavy,
    borderRadius: 12,
    padding: 12,
  },
  promptText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  cameraWrap: { flex: 1, borderRadius: 22, overflow: 'hidden', borderWidth: 2, borderColor: Colors.border },
  camera: { flex: 1 },
  footer: { marginTop: 16 },
  btn: { backgroundColor: Colors.primaryBlue, borderRadius: 14, paddingVertical: 15, alignItems: 'center', marginTop: 10 },
  btnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  cancelBtn: { paddingVertical: 14, alignItems: 'center' },
  cancelText: { color: Colors.textSecondary, fontSize: 14, fontWeight: '600' },
  resultBox: { flex: 1, justifyContent: 'center' },
  metricsCard: {
    marginTop: 16,
    marginBottom: 18,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 16,
    padding: 16,
    gap: 8,
  },
  metricLine: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary },
});
