import React from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { MobileAuthProvider } from '@/context/MobileAuthContext';

export default function RootLayout() {
  return (
    <MobileAuthProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }} />
    </MobileAuthProvider>
  );
}
