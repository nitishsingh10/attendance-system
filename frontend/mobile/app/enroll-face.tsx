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
import { CameraView, useCameraPermissions } from 'expo-camera';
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
import { useMobileAuth } from '@/context/MobileAuthContext';

export default function EnrollFaceScreen() {
  usePreventScreenCapture();

  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const { refresh } = useMobileAuth();
  const router = useRouter();
  const [capturing, setCapturing] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [selectedLens, setSelectedLens] = useState(LENS_WIDE);
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const [availableLenses, setAvailableLenses] = useState<string[]>([]);

  const captureAndEnroll = async () => {
    if (!cameraRef.current) return;
    setCapturing(true);
    try {
      const frames: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const photo = await cameraRef.current.takePictureAsync({
          base64: false,
          quality: 0.72,
          shutterSound: false,
        });
        const resizedB64 = photo ? await resizeCapturedPhotoBase64(photo) : null;
        if (resizedB64) frames.push(resizedB64);
        if (i < 2) await new Promise((r) => setTimeout(r, 350));
      }

      if (frames.length === 0) {
        throw new Error('Could not capture facial frames.');
      }

      const res = await mobileFetch<{ qualityScore: number }>('/api/v1/student/biometrics/enroll', {
        method: 'POST',
        body: JSON.stringify({ imagesBase64: frames }),
      });

      await refresh();
      Alert.alert(
        'Enrollment Complete',
        `Encrypted facial template saved (quality ${(res.qualityScore * 100).toFixed(0)}%).`,
        [{ text: 'Done', onPress: () => router.back() }]
      );
    } catch (err) {
      Alert.alert('Enrollment Failed', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setCapturing(false);
    }
  };

  if (!permission) return <View style={styles.container} />;

  if (!permission.granted) {
    return (
      <SafeAreaView style={styles.center}>
        <Ionicons name="camera-outline" size={36} color={Colors.heroNavy} />
        <Text style={styles.title}>Camera Permission Required</Text>
        <Text style={styles.desc}>
          Allow camera access to capture your encrypted facial verification template.
        </Text>
        <TouchableOpacity style={styles.btn} onPress={requestPermission}>
          <Text style={styles.btnText}>Grant Camera Permission</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <Text style={styles.title}>Facial Enrollment</Text>
          <View style={styles.privacyBadge}>
            <Ionicons name="lock-closed" size={12} color={Colors.emeraldText} />
            <Text style={styles.privacyText}>Encrypted</Text>
          </View>
        </View>
        <Text style={styles.desc}>
          Center your face inside the oval in clear lighting. Raw frames are discarded immediately.
        </Text>
      </View>

      <View style={styles.cameraWrap}>
        <PinchZoomContainer zoom={zoom} onChangeZoom={setZoom}>
          <CameraView
            ref={cameraRef}
            style={styles.camera}
            facing={facing}
            zoom={zoom}
            selectedLens={selectedLens}
            onAvailableLensesChanged={(e) => setAvailableLenses(e.lenses || [])}
          />
        </PinchZoomContainer>
        <View style={styles.overlay} pointerEvents="none">
          <View style={styles.ovalGuide} />
          {capturing && (
            <View style={[styles.captureBadge, { bottom: 64 }]}>
              <Text style={styles.captureText}>Scanning face...</Text>
            </View>
          )}
        </View>
        <CameraControlsOverlay
          zoom={zoom}
          onChangeZoom={setZoom}
          selectedLens={selectedLens}
          availableLenses={availableLenses}
          onSelectLens={setSelectedLens}
          facing={facing}
          onFlipCamera={() => {
            setFacing((prev) => (prev === 'front' ? 'back' : 'front'));
            setSelectedLens(LENS_WIDE);
            setZoom(0);
          }}
        />
      </View>

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.btn, capturing && { opacity: 0.6 }]}
          disabled={capturing}
          onPress={captureAndEnroll}
        >
          {capturing ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.btnText}>Capture &amp; Enroll Face</Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity style={styles.cancelBtn} onPress={() => router.back()}>
          <Text style={styles.cancelText}>Cancel</Text>
        </TouchableOpacity>
      </View>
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
  headerTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  privacyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Colors.emeraldBg,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  privacyText: { fontSize: 11, fontWeight: '700', color: Colors.emeraldText },
  desc: { marginTop: 6, fontSize: 13, color: Colors.textSecondary, lineHeight: 19 },
  cameraWrap: {
    flex: 1,
    borderRadius: 24,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: Colors.border,
  },
  camera: { flex: 1 },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ovalGuide: {
    width: 220,
    height: 290,
    borderRadius: 145,
    borderWidth: 2.5,
    borderColor: 'rgba(255,255,255,0.85)',
    borderStyle: 'dashed',
  },
  captureBadge: {
    position: 'absolute',
    bottom: 20,
    backgroundColor: Colors.heroNavy,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  captureText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  footer: { marginTop: 16, gap: 8 },
  btn: {
    backgroundColor: Colors.primaryBlue,
    borderRadius: 14,
    paddingVertical: 15,
    paddingHorizontal: 20,
    alignItems: 'center',
  },
  btnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  cancelBtn: { paddingVertical: 12, alignItems: 'center' },
  cancelText: { color: Colors.textSecondary, fontSize: 14, fontWeight: '600' },
});
