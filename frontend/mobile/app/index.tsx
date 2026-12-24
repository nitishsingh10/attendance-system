import React, { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useMobileAuth } from '@/context/MobileAuthContext';
import { Colors } from '@/theme/colors';

export default function IndexGate() {
  const { user, loading } = useMobileAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/(auth)/login');
    } else if (!user.registrationCompleted) {
      router.replace('/(auth)/register');
    } else {
      router.replace('/(tabs)/home');
    }
  }, [user, loading, router]);

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.background }}>
      <ActivityIndicator size="large" color={Colors.heroNavy} />
    </View>
  );
}
