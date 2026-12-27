import React, { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';
import { API_URL } from '@/services/api';
import { useMobileAuth } from '@/context/MobileAuthContext';

WebBrowser.maybeCompleteAuthSession();

export default function MobileLoginScreen() {
  const { completeExternalLogin } = useMobileAuth();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleGoogleSignIn = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const returnUrl = Linking.createURL('auth-callback');
      const authStartUrl = `${API_URL}/api/v1/auth/google/mobile-start?returnUrl=${encodeURIComponent(
        returnUrl
      )}`;

      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.location.href = authStartUrl;
        return;
      }

      const result = await WebBrowser.openAuthSessionAsync(authStartUrl, returnUrl);
      if (result.type !== 'success' || !result.url) {
        if (result.type !== 'cancel' && result.type !== 'dismiss') {
          setError('Google sign-in did not complete.');
        }
        return;
      }

      const parsed = Linking.parse(result.url);
      const errParam = parsed.queryParams?.error;
      if (errParam) {
        setError(String(errParam));
        return;
      }

      const token = parsed.queryParams?.token;
      const requiresReg = parsed.queryParams?.requiresRegistration === 'true';
      if (!token) {
        setError('Authentication completed without a session token.');
        return;
      }

      await completeExternalLogin(String(token));
      router.replace(requiresReg ? '/(auth)/register' : '/(tabs)/home');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete Google Sign-In');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.content}>
        <View style={styles.heroBox}>
          <View style={styles.iconCircle}>
            <Ionicons name="shield-checkmark" size={28} color="#FFFFFF" />
          </View>
          <Text style={styles.heroTitle}>PW Attendance</Text>
          <Text style={styles.heroSubtitle}>
            Sign in with Google to verify your device and mark classroom attendance.
          </Text>
        </View>

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        <TouchableOpacity
          style={[styles.googleButton, submitting && styles.disabledBtn]}
          disabled={submitting}
          onPress={handleGoogleSignIn}
        >
          {submitting ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <>
              <Ionicons name="logo-google" size={18} color="#FFFFFF" />
              <Text style={styles.googleBtnText}>Continue with Google</Text>
            </>
          )}
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  content: { flex: 1, justifyContent: 'center', padding: 24 },
  heroBox: {
    backgroundColor: Colors.heroNavy,
    borderRadius: 24,
    padding: 28,
    marginBottom: 24,
  },
  iconCircle: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: Colors.heroIndigo,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  heroTitle: { fontSize: 24, fontWeight: '700', color: '#FFFFFF' },
  heroSubtitle: { marginTop: 8, fontSize: 14, lineHeight: 20, color: '#CBD5E1' },
  errorBox: {
    backgroundColor: Colors.redBg,
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
  },
  errorText: { color: Colors.redText, fontSize: 13, fontWeight: '500' },
  googleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: Colors.primaryBlue,
    borderRadius: 14,
    paddingVertical: 16,
  },
  disabledBtn: { opacity: 0.55 },
  googleBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '600' },
});
