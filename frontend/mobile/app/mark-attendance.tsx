import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  AppState,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions, BarcodeScanningResult } from 'expo-camera';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Colors } from '@/theme/colors';
import {
  CameraControlsOverlay,
  LENS_WIDE,
  PinchZoomContainer,
} from '@/components/CameraControlsOverlay';
import { mobileFetch } from '@/services/api';
import { resizeCapturedPhotoBase64 } from '@/services/imageResize';
import {
  computeFramesHash,
  getDeviceHardwareBinding,
  signAttendanceChallenge,
} from '@/services/deviceCrypto';
import {
  getLiveGpsFixAsync,
  LiveGpsFix,
  startGpsWatcherAsync,
} from '@/services/locationService';
import {
  hasUltrasonicMicPermissionAsync,
  isUltrasonicNativeAvailable,
  recordUltrasonicPcmAsync,
  requestUltrasonicMicPermissionAsync,
} from '../modules/ultrasonic-audio';
import {
  decodePcmBase64ToFloat32,
  decodeUltrasonicPacket,
} from '@/services/ultrasonicDecoder';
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
      qrValid: boolean;
      deviceSignatureValid: boolean;
      gpsVerified?: boolean;
      gpsDistanceMeters?: number | null;
      ultrasonicVerified?: boolean;
      ultrasonicConfidence?: number | null;
      faceConfidence: number | null;
      environmentConfidence: number | null;
      livenessScore: number | null;
    };
  };
}

const CHALLENGE_LABELS: Record<string, string> = {
  blink: 'Blink naturally twice while keeping the classroom behind you',
  turn_left: 'Turn your head slightly left, then back to center',
  turn_right: 'Turn your head slightly right, then back to center',
  smile: 'Smile briefly while keeping the classroom visible behind you',
};

export default function MarkAttendanceScreen() {
  usePreventScreenCapture();

  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const { localDeviceId, deviceBoundHere, mlSettings } = useMobileAuth();
  const router = useRouter();

  const [step, setStep] = useState<'scan_qr' | 'capture_biometric' | 'result'>('scan_qr');
  const [scanLock, setScanLock] = useState(false);
  const [syncingQr, setSyncingQr] = useState(false);
  const [waitingAudio, setWaitingAudio] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [scanZoom, setScanZoom] = useState(0);
  const [scanLens, setScanLens] = useState(LENS_WIDE);
  const [captureZoom, setCaptureZoom] = useState(0);
  const [captureLens, setCaptureLens] = useState(LENS_WIDE);
  const [captureFacing, setCaptureFacing] = useState<'front' | 'back'>('front');
  const [availableLenses, setAvailableLenses] = useState<string[]>([]);
  const [challengeData, setChallengeData] = useState<ChallengePayload | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SubmissionResult['record'] | null>(null);

  const latestFixRef = useRef<LiveGpsFix | null>(null);
  const latestAudioRef = useRef<{ code: string; confidence: number; decodedAt: number } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<'checking' | 'ready' | 'mocked' | 'denied'>('checking');
  const [audioStatus, setAudioStatus] = useState<'listening' | 'verified' | 'denied' | 'unsupported'>(
    'listening'
  );

  // Foreground GPS watcher & mock-location detector
  useEffect(() => {
    if (!permission?.granted || step === 'result') return;
    let active = true;
    let subscription: { remove: () => void } | null = null;

    getLiveGpsFixAsync()
      .then((fix) => {
        if (!active) return;
        latestFixRef.current = fix;
        setGpsStatus('ready');
      })
      .catch((err) => {
        if (!active) return;
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        setGpsStatus(msg.includes('mock') ? 'mocked' : 'denied');
      });

    startGpsWatcherAsync(
      (fix) => {
        if (!active) return;
        latestFixRef.current = fix;
        setGpsStatus('ready');
      },
      (msg) => {
        if (!active) return;
        setGpsStatus(msg.toLowerCase().includes('mock') ? 'mocked' : 'denied');
      }
    )
      .then((sub) => {
        if (active) subscription = sub;
        else sub?.remove();
      })
      .catch(() => null);

    return () => {
      active = false;
      subscription?.remove();
    };
  }, [permission?.granted, step]);

  // Continuous rolling near-ultrasonic (18.2–19.6 kHz) listener while scanning QR
  useEffect(() => {
    if (!permission?.granted || step !== 'scan_qr') return;
    if (!isUltrasonicNativeAvailable()) {
      setAudioStatus('unsupported');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        let granted = await hasUltrasonicMicPermissionAsync();
        if (!granted) {
          granted = await requestUltrasonicMicPermissionAsync();
        }
        if (!granted) {
          if (!cancelled) setAudioStatus('denied');
          return;
        }

        while (!cancelled) {
          const pcm = await recordUltrasonicPcmAsync(1300);
          if (cancelled || !pcm?.pcmBase64) break;

          const samples = decodePcmBase64ToFloat32(pcm.pcmBase64);
          const decoded = decodeUltrasonicPacket(samples, pcm.sampleRate);
          if (decoded && !cancelled) {
            latestAudioRef.current = {
              code: decoded.code,
              confidence: decoded.confidence,
              decodedAt: Date.now(),
            };
            setAudioStatus('verified');
            setWaitingAudio(false);
          }
        }
      } catch {
        if (!cancelled) setAudioStatus('listening');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [permission?.granted, step]);

  // Anti-tamper guard: invalidate active challenge if student backgrounds/leaves app mid-flow
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active' && step === 'capture_biometric') {
        setChallengeData(null);
        setScanLock(false);
        setStep('scan_qr');
        Alert.alert(
          'Session Interrupted',
          'Leaving the app cancels the active challenge. Scan the classroom QR again.'
        );
      }
    });
    return () => sub.remove();
  }, [step]);

  const handleBarcodeScanned = async (scan: BarcodeScanningResult) => {
    if (scanLock || step !== 'scan_qr') return;
    const raw = scan.data?.trim() || '';

    // Support Live Rotating QR (`pwatt://q/...`) and Static Session QR (`pwatt://session/...`)
    const staticMatch = raw.match(/^pwatt:\/\/session\/([A-Za-z0-9_-]+)$/);
    const rotatingMatch = raw.match(/^pwatt:\/\/q\/([A-Za-z0-9_-]+)\.(\d+\.[0-9a-fA-F]{16})$/);
    if (!staticMatch && !rotatingMatch) return;

    if (staticMatch && mlSettings.rotatingQrRequired !== false) {
      setScanLock(true);
      Alert.alert(
        'Static QR Rejected',
        'Live rotating QR security is active. Scan the live classroom screen directly.',
        [{ text: 'OK', onPress: () => setScanLock(false) }]
      );
      return;
    }

    const sessionPublicCode = staticMatch ? staticMatch[1] : rotatingMatch![1];
    const qrToken = rotatingMatch ? rotatingMatch[2] : null;
    if (!localDeviceId || !deviceBoundHere) {
      Alert.alert('Device Not Bound', 'Bind this device in Profile before marking attendance.');
      return;
    }

    setScanLock(true);
    setSyncingQr(false);
    try {
      const hardware = await getDeviceHardwareBinding();
      if (hardware.deviceIntegrity.isRooted) {
        throw new Error('Rooted or jailbroken devices are blocked from marking attendance.');
      }
      if (!hardware.deviceIntegrity.isPhysicalDevice) {
        throw new Error('Emulators are blocked from marking attendance.');
      }

      // If ultrasonic is required and rolling listener hasn't caught a packet yet, wait briefly for next live QR
      const recentAudio =
        latestAudioRef.current && Date.now() - latestAudioRef.current.decodedAt <= 4500
          ? latestAudioRef.current
          : null;
      if (mlSettings.ultrasonicRequired && !recentAudio && audioStatus === 'listening') {
        setWaitingAudio(true);
        setTimeout(() => setScanLock(false), 300);
        return;
      }
      setWaitingAudio(false);

      // Require fresh high-accuracy non-mocked GPS fix
      const gpsFix =
        latestFixRef.current && Date.now() - latestFixRef.current.capturedAt <= 15000
          ? latestFixRef.current
          : await getLiveGpsFixAsync();
      latestFixRef.current = gpsFix;

      const payload = await mobileFetch<ChallengePayload>(
        `/api/v1/sessions/${encodeURIComponent(sessionPublicCode)}/challenge`,
        {
          method: 'POST',
          body: JSON.stringify({
            deviceId: localDeviceId,
            qrToken,
            deviceFingerprint: hardware.deviceFingerprint,
            location: gpsFix,
            ultrasonicToken: recentAudio?.code ?? null,
            ultrasonicConfidence: recentAudio?.confidence ?? null,
            deviceIntegrity: hardware.deviceIntegrity,
          }),
        }
      );
      setTorchOn(false);
      setChallengeData(payload);
      setStep('capture_biometric');
    } catch (err) {
      const e = err as Error & { code?: string };
      if (e.code === 'QR_TOKEN_EXPIRED') {
        // Frame rotated mid-scan — silently unlock after 150ms to catch the next live frame
        setSyncingQr(true);
        setTimeout(() => setScanLock(false), 150);
        return;
      }
      Alert.alert('QR Error', e.message || 'Unable to start challenge', [
        { text: 'Retry Scan', onPress: () => setScanLock(false) },
      ]);
    }
  };

  const captureAndSubmit = async () => {
    if (!cameraRef.current || !challengeData || !localDeviceId) return;
    setSubmitting(true);
    try {
      const hardware = await getDeviceHardwareBinding();
      if (hardware.deviceIntegrity.isRooted || !hardware.deviceIntegrity.isPhysicalDevice) {
        throw new Error('Device integrity check failed.');
      }

      // Sample burst frames in ML mode, or 1 sharp proof photo in manual photo review mode
      // Resize to <= 1280px before hashing and signing to prevent ML OOM under load
      const frames: string[] = [];
      const frameCount = mlSettings.mlVerificationEnabled ? 3 : 1;
      for (let i = 0; i < frameCount; i += 1) {
        const photo = await cameraRef.current.takePictureAsync({
          base64: false,
          quality: 0.72,
          shutterSound: false,
        });
        const resizedB64 = photo ? await resizeCapturedPhotoBase64(photo) : null;
        if (resizedB64) frames.push(resizedB64);
        if (i < frameCount - 1) {
          await new Promise((r) => setTimeout(r, 450));
        }
      }

      if (frames.length === 0) {
        throw new Error('Camera failed to capture frames.');
      }

      const gpsFix =
        latestFixRef.current && Date.now() - latestFixRef.current.capturedAt <= 8000
          ? latestFixRef.current
          : await getLiveGpsFixAsync();
      latestFixRef.current = gpsFix;

      const { challenge } = challengeData;
      const signedTimestamp = Math.floor(Date.now() / 1000);
      const framesHash = computeFramesHash(frames);
      const latFixed = gpsFix.latitude.toFixed(5);
      const lngFixed = gpsFix.longitude.toFixed(5);
      const messageToSign = `${challenge.challengeId}:${challenge.nonce}:${challenge.sessionId}:${signedTimestamp}:${framesHash}:${latFixed}:${lngFixed}`;
      const deviceSignature = await signAttendanceChallenge(messageToSign);

      const res = await mobileFetch<SubmissionResult>('/api/v1/student/attendance/submit', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: challenge.sessionId,
          deviceId: localDeviceId,
          deviceFingerprint: hardware.deviceFingerprint,
          challengeId: challenge.challengeId,
          nonce: challenge.nonce,
          serverSignature: challenge.serverSignature,
          deviceSignature,
          signedTimestamp,
          framesHash,
          framesBase64: frames,
          location: gpsFix,
          deviceIntegrity: hardware.deviceIntegrity,
        }),
      });

      setResult(res.record);
      setStep('result');
    } catch (err) {
      const e = err as Error & {
        retryRequired?: boolean;
        nextChallenge?: ChallengePayload['challenge'];
      };
      if (e.retryRequired && e.nextChallenge) {
        setChallengeData((prev) => (prev ? { ...prev, challenge: e.nextChallenge! } : prev));
      }
      Alert.alert(
        e.retryRequired ? 'Capture Unclear — Retry' : 'Submission Failed',
        e.message || 'Please scan the QR again.'
      );
      if (!e.retryRequired || !e.nextChallenge) {
        setScanLock(false);
        setChallengeData(null);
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
        <Ionicons name="camera-outline" size={36} color={Colors.heroNavy} />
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
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {step === 'scan_qr' && (
        <>
          <View style={styles.header}>
            <View style={styles.headerRow}>
              <Text style={styles.title}>Scan Classroom QR</Text>
              <TouchableOpacity
                style={styles.torchBtn}
                onPress={() => setTorchOn((prev) => !prev)}
              >
                <Ionicons
                  name={torchOn ? 'flash' : 'flash-outline'}
                  size={18}
                  color={Colors.textPrimary}
                />
              </TouchableOpacity>
            </View>
            <Text style={styles.desc}>Align the projected QR code inside the frame below.</Text>
            <View style={styles.sensorRow}>
              <View
                style={[
                  styles.sensorPill,
                  gpsStatus === 'ready'
                    ? styles.sensorPillOk
                    : gpsStatus === 'mocked' || gpsStatus === 'denied'
                      ? styles.sensorPillErr
                      : styles.sensorPillWarn,
                ]}
              >
                <Ionicons
                  name="location-outline"
                  size={13}
                  color={gpsStatus === 'ready' ? Colors.emeraldText : Colors.textPrimary}
                />
                <Text style={styles.sensorText}>
                  {gpsStatus === 'ready'
                    ? 'GPS Locked'
                    : gpsStatus === 'mocked'
                      ? 'Mock GPS Blocked'
                      : gpsStatus === 'denied'
                        ? 'GPS Required'
                        : 'Checking GPS...'}
                </Text>
              </View>
              {mlSettings.ultrasonicRequired && (
                <View
                  style={[
                    styles.sensorPill,
                    audioStatus === 'verified'
                      ? styles.sensorPillOk
                      : audioStatus === 'denied'
                        ? styles.sensorPillErr
                        : styles.sensorPillWarn,
                  ]}
                >
                  <Ionicons
                    name="volume-high-outline"
                    size={13}
                    color={audioStatus === 'verified' ? Colors.emeraldText : Colors.textPrimary}
                  />
                  <Text style={styles.sensorText}>
                    {audioStatus === 'verified'
                      ? 'Room Audio Verified'
                      : audioStatus === 'denied'
                        ? 'Mic Required'
                        : audioStatus === 'unsupported'
                          ? 'Native Audio Required'
                          : 'Listening Room Audio...'}
                  </Text>
                </View>
              )}
            </View>
          </View>

          <View style={styles.cameraWrap}>
            <PinchZoomContainer zoom={scanZoom} onChangeZoom={setScanZoom}>
              <CameraView
                style={styles.camera}
                facing="back"
                enableTorch={torchOn}
                zoom={scanZoom}
                selectedLens={scanLens}
                onAvailableLensesChanged={(e) => setAvailableLenses(e.lenses || [])}
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={handleBarcodeScanned}
              />
            </PinchZoomContainer>
            <View style={styles.viewfinderOverlay} pointerEvents="none">
              <View style={styles.qrFrame}>
                <View style={[styles.corner, styles.tl]} />
                <View style={[styles.corner, styles.tr]} />
                <View style={[styles.corner, styles.bl]} />
                <View style={[styles.corner, styles.br]} />
              </View>
              {(syncingQr || waitingAudio) && (
                <View style={[styles.phasePill, { bottom: 64 }]}>
                  <Text style={styles.phaseText}>
                    {waitingAudio ? 'Listening for classroom beacon...' : 'Syncing live QR...'}
                  </Text>
                </View>
              )}
            </View>
            <CameraControlsOverlay
              zoom={scanZoom}
              onChangeZoom={setScanZoom}
              selectedLens={scanLens}
              availableLenses={availableLenses}
              onSelectLens={setScanLens}
              facing="back"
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
            <View style={styles.classRow}>
              <Text style={styles.classBadge}>{challengeData.session.subjectCode}</Text>
              <Text style={styles.classBadge}>{challengeData.session.batchCode}</Text>
              {challengeData.session.classroomCode && (
                <Text style={styles.classBadge}>Room {challengeData.session.classroomCode}</Text>
              )}
            </View>
            <View style={styles.promptBanner}>
              <Ionicons name="sparkles" size={16} color="#93C5FD" />
              <Text style={styles.promptText}>
                {mlSettings.mlVerificationEnabled
                  ? CHALLENGE_LABELS[challengeData.challenge.livenessChallenge] ||
                    challengeData.challenge.livenessChallenge
                  : 'Take a clear live photo in the classroom for faculty gallery review'}
              </Text>
            </View>
          </View>

          <View style={styles.cameraWrap}>
            <PinchZoomContainer zoom={captureZoom} onChangeZoom={setCaptureZoom}>
              <CameraView
                ref={cameraRef}
                style={styles.camera}
                facing={captureFacing}
                zoom={captureZoom}
                selectedLens={captureLens}
                onAvailableLensesChanged={(e) => setAvailableLenses(e.lenses || [])}
              />
            </PinchZoomContainer>
            <View style={styles.viewfinderOverlay} pointerEvents="none">
              <View style={styles.ovalGuide} />
              {submitting && (
                <View style={[styles.phasePill, { bottom: 64 }]}>
                  <Text style={styles.phaseText}>
                    {mlSettings.mlVerificationEnabled ? 'Verifying live...' : 'Saving photo...'}
                  </Text>
                </View>
              )}
            </View>
            <CameraControlsOverlay
              zoom={captureZoom}
              onChangeZoom={setCaptureZoom}
              selectedLens={captureLens}
              availableLenses={availableLenses}
              onSelectLens={setCaptureLens}
              facing={captureFacing}
              onFlipCamera={() => {
                setCaptureFacing((prev) => (prev === 'front' ? 'back' : 'front'));
                setCaptureLens(LENS_WIDE);
                setCaptureZoom(0);
              }}
            />
          </View>

          <View style={styles.footer}>
            <TouchableOpacity
              style={[styles.btn, submitting && { opacity: 0.65 }]}
              disabled={submitting}
              onPress={captureAndSubmit}
            >
              {submitting ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.btnText}>
                  {mlSettings.mlVerificationEnabled
                    ? 'Verify & Mark Attendance'
                    : 'Capture Photo & Mark Present'}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </>
      )}

      {step === 'result' && result && (
        <View style={styles.resultBox}>
          <View style={styles.resultHeader}>
            <Ionicons
              name={
                result.status === 'approved'
                  ? 'checkmark-circle'
                  : result.status === 'pending'
                    ? 'time'
                    : result.status === 'flagged'
                      ? 'alert-circle'
                      : 'close-circle'
              }
              size={48}
              color={
                result.status === 'approved'
                  ? Colors.emeraldText
                  : result.status === 'pending' || result.status === 'flagged'
                    ? Colors.amberText
                    : Colors.redText
              }
            />
            <Text style={styles.resultTitle}>Attendance {result.status.toUpperCase()}</Text>
            <Text style={styles.desc}>
              {result.status === 'approved'
                ? result.signals.faceConfidence === null
                  ? 'Live QR, device signature, and classroom photo proof recorded.'
                  : 'All cryptographic, biometric, and room checks passed.'
                : result.status === 'pending'
                  ? 'Live QR, device signature, and classroom photo proof submitted for Faculty Review.'
                  : result.status === 'flagged'
                    ? 'Submitted for Faculty Review with verification signals attached.'
                    : 'Verification checks did not pass.'}
            </Text>
          </View>

          <View style={styles.metricsCard}>
            <View style={styles.signalRow}>
              <Text style={styles.signalLabel}>QR &amp; Device Integrity</Text>
              <Text style={styles.signalValue}>
                {result.signals.qrValid && result.signals.deviceSignatureValid ? 'Verified' : 'Failed'}
              </Text>
            </View>
            <View style={styles.signalRow}>
              <Text style={styles.signalLabel}>Campus GPS Geofence</Text>
              <Text style={styles.signalValue}>
                {result.signals.gpsVerified
                  ? `Verified${
                      result.signals.gpsDistanceMeters !== null &&
                      result.signals.gpsDistanceMeters !== undefined
                        ? ` (${Math.round(result.signals.gpsDistanceMeters)}m)`
                        : ''
                    }`
                  : 'Checked'}
              </Text>
            </View>
            <View style={styles.signalRow}>
              <Text style={styles.signalLabel}>Room Ultrasonic (18.2–19.6 kHz)</Text>
              <Text style={styles.signalValue}>
                {result.signals.ultrasonicVerified ? 'Verified' : 'Skipped'}
              </Text>
            </View>
            <View style={styles.signalRow}>
              <Text style={styles.signalLabel}>Facial Match</Text>
              <Text style={styles.signalValue}>
                {result.signals.faceConfidence !== null
                  ? `${(result.signals.faceConfidence * 100).toFixed(1)}%`
                  : 'N/A'}
              </Text>
            </View>
            <View style={styles.signalRow}>
              <Text style={styles.signalLabel}>Classroom Context</Text>
              <Text style={styles.signalValue}>
                {result.signals.environmentConfidence !== null
                  ? `${(result.signals.environmentConfidence * 100).toFixed(1)}%`
                  : 'No Ref'}
              </Text>
            </View>
            <View style={styles.signalRow}>
              <Text style={styles.signalLabel}>Liveness Score</Text>
              <Text style={styles.signalValue}>
                {result.signals.livenessScore !== null
                  ? `${(result.signals.livenessScore * 100).toFixed(1)}%`
                  : 'N/A'}
              </Text>
            </View>
          </View>

          <TouchableOpacity style={styles.btn} onPress={() => router.replace('/(tabs)/home')}>
            <Text style={styles.btnText}>Back to Home</Text>
          </TouchableOpacity>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background, padding: 20 },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: Colors.background,
    gap: 10,
  },
  header: { marginBottom: 14 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  torchBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  desc: { marginTop: 6, fontSize: 13, color: Colors.textSecondary, lineHeight: 19 },
  classRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  classBadge: {
    backgroundColor: Colors.slateBadge,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    fontSize: 11,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  promptBanner: {
    marginTop: 10,
    backgroundColor: Colors.heroNavy,
    borderRadius: 14,
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  promptText: { flex: 1, color: '#FFFFFF', fontSize: 13, fontWeight: '600', lineHeight: 18 },
  cameraWrap: {
    flex: 1,
    borderRadius: 24,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: Colors.border,
  },
  camera: { flex: 1 },
  viewfinderOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrFrame: { width: 220, height: 220, position: 'relative' },
  corner: { position: 'absolute', width: 32, height: 32, borderColor: '#FFFFFF' },
  tl: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4, borderTopLeftRadius: 12 },
  tr: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4, borderTopRightRadius: 12 },
  bl: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4, borderBottomLeftRadius: 12 },
  br: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4, borderBottomRightRadius: 12 },
  ovalGuide: {
    width: 210,
    height: 280,
    borderRadius: 140,
    borderWidth: 2.5,
    borderColor: 'rgba(255,255,255,0.85)',
    borderStyle: 'dashed',
  },
  phasePill: {
    position: 'absolute',
    bottom: 20,
    backgroundColor: Colors.heroNavy,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  phaseText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  footer: { marginTop: 16 },
  btn: {
    backgroundColor: Colors.primaryBlue,
    borderRadius: 14,
    paddingVertical: 15,
    paddingHorizontal: 20,
    alignItems: 'center',
    marginTop: 10,
  },
  btnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  secondaryBtn: {
    marginTop: 10,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
  },
  secondaryBtnText: { color: Colors.textPrimary, fontSize: 13, fontWeight: '600' },
  cancelBtn: { paddingVertical: 14, alignItems: 'center' },
  cancelText: { color: Colors.textSecondary, fontSize: 14, fontWeight: '600' },
  resultBox: { flex: 1, justifyContent: 'center' },
  resultHeader: { alignItems: 'center', marginBottom: 20 },
  resultTitle: { marginTop: 12, fontSize: 22, fontWeight: '800', color: Colors.textPrimary },
  metricsCard: {
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 16,
    padding: 16,
    gap: 12,
    marginBottom: 16,
  },
  signalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  signalLabel: { fontSize: 13, color: Colors.textSecondary, fontWeight: '500' },
  signalValue: { fontSize: 13, color: Colors.textPrimary, fontWeight: '700' },
  sensorRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  sensorPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  sensorPillOk: { backgroundColor: Colors.emeraldBg, borderColor: '#A7F3D0' },
  sensorPillWarn: { backgroundColor: Colors.slateBadge, borderColor: Colors.border },
  sensorPillErr: { backgroundColor: Colors.redBg, borderColor: '#FECACA' },
  sensorText: { fontSize: 11, fontWeight: '700', color: Colors.textPrimary },
});
