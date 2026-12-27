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
import { useRouter } from 'expo-router';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';
import { useMobileAuth } from '@/context/MobileAuthContext';

export default function EnrollFaceScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const { refresh } = useMobileAuth();
  const router = useRouter();
  const [capturing, setCapturing] = useState(false);

  const captureAndEnroll = async () => {
    if (!cameraRef.current) return;
    setCapturing(true);
    try {
      const frames: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const photo = await cameraRef.current.takePictureAsync({
          base64: true,
          quality: 0.65,
          shutterSound: false,
        });
        if (photo?.base64) frames.push(photo.base64);
        await new Promise((r) => setTimeout(r, 350));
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
        `Encrypted facial template saved (quality score ${(res.qualityScore * 100).toFixed(0)}%). Raw photos were discarded.`,
        [{ text: 'OK', onPress: () => router.back() }]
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
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Facial Enrollment</Text>
        <Text style={styles.desc}>
          Look directly at the front camera in clear lighting. Raw frames are deleted immediately
          after generating your encrypted embedding.
        </Text>
      </View>

      <View style={styles.cameraWrap}>
        <CameraView ref={cameraRef} style={styles.camera} facing="front" />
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
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: Colors.background },
  header: { marginBottom: 16 },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  desc: { marginTop: 6, fontSize: 13, color: Colors.textSecondary, lineHeight: 19 },
  cameraWrap: { flex: 1, borderRadius: 22, overflow: 'hidden', borderWidth: 2, borderColor: Colors.border },
  camera: { flex: 1 },
  footer: { marginTop: 18, gap: 10 },
  btn: { backgroundColor: Colors.primaryBlue, borderRadius: 14, paddingVertical: 15, alignItems: 'center' },
  btnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  cancelBtn: { paddingVertical: 12, alignItems: 'center' },
  cancelText: { color: Colors.textSecondary, fontSize: 14, fontWeight: '600' },
});
