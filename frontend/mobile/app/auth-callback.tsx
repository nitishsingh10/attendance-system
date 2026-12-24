import React, { useEffect, useState } from 'react';
import { View, Text, ActivityIndicator, TouchableOpacity, StyleSheet } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Colors } from '@/theme/colors';
import { useMobileAuth } from '@/context/MobileAuthContext';

export default function MobileAuthCallbackScreen() {
  const params = useLocalSearchParams<{
    token?: string;
    requiresRegistration?: string;
    error?: string;
  }>();
  const { completeExternalLogin } = useMobileAuth();
  const router = useRouter();
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (params.error) {
      setErrMsg(String(params.error));
      return;
    }
    if (!params.token) {
      setErrMsg('No authentication token returned.');
      return;
    }

    completeExternalLogin(String(params.token))
      .then(() => {
        const needsReg = params.requiresRegistration === 'true';
        router.replace(needsReg ? '/(auth)/register' : '/(tabs)/home');
      })
      .catch((e) => setErrMsg(e instanceof Error ? e.message : 'Sign-in failed'));
  }, [params.token, params.requiresRegistration, params.error, completeExternalLogin, router]);

  return (
    <View style={styles.container}>
      {errMsg ? (
        <>
          <Text style={styles.errTitle}>Sign-In Error</Text>
          <Text style={styles.errBody}>{errMsg}</Text>
          <TouchableOpacity style={styles.btn} onPress={() => router.replace('/(auth)/login')}>
            <Text style={styles.btnText}>Back to Sign In</Text>
          </TouchableOpacity>
        </>
      ) : (
        <>
          <ActivityIndicator size="large" color={Colors.heroNavy} />
          <Text style={styles.loadingText}>Completing sign-in...</Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: Colors.background },
  loadingText: { marginTop: 12, fontSize: 14, color: Colors.textSecondary },
  errTitle: { fontSize: 18, fontWeight: '700', color: Colors.redText },
  errBody: { marginTop: 8, fontSize: 13, color: Colors.textSecondary, textAlign: 'center' },
  btn: { marginTop: 20, backgroundColor: Colors.primaryBlue, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12 },
  btnText: { color: '#FFFFFF', fontWeight: '600' },
});
