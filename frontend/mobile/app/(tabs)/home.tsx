import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  RefreshControl,
  StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';
import { useMobileAuth } from '@/context/MobileAuthContext';
import { ScreenHeader } from '@/components/ScreenHeader';
import { HeroAttendanceCard } from '@/components/HeroAttendanceCard';
import { StatTile } from '@/components/StatTile';
import { AlertBanner } from '@/components/AlertBanner';

interface DashboardSummary {
  overall: {
    attended: number;
    missed: number;
    totalSessions: number;
    percentage: number;
  };
  courses: Array<{
    batchSubjectId: string;
    subjectCode: string;
    percentage: number;
    standing: string;
    minAttendancePercent: number;
  }>;
}

export default function MobileHomeScreen() {
  const { user, profile, deviceBoundHere, refresh } = useMobileAuth();
  const router = useRouter();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await mobileFetch<DashboardSummary>('/api/v1/student/dashboard');
      setSummary(res);
    } catch {
      // Handled gracefully
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refresh(), loadDashboard()]);
    setRefreshing(false);
  };

  const readyToMark = deviceBoundHere;

  const lowAttendanceCourses = (summary?.courses || []).filter(
    (c) => c.standing === 'Poor' || c.standing === 'Warning'
  );

  const ctaLabel = !deviceBoundHere ? 'Register This Device' : 'Scan QR & Mark Attendance';

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <ScreenHeader
          name={user?.fullName || 'Student'}
          batchCode={profile?.batch?.code}
          rollNumber={profile?.rollNumber}
          ready={readyToMark}
        />

        <HeroAttendanceCard
          percentage={summary?.overall.percentage ?? 0}
          attended={summary?.overall.attended ?? 0}
          totalSessions={summary?.overall.totalSessions ?? 0}
          readyToMark={readyToMark}
          ctaLabel={ctaLabel}
          onPressCta={() => {
            if (!deviceBoundHere) router.push('/(tabs)/profile');
            else router.push('/mark-attendance');
          }}
        />

        <View style={styles.kpiGrid}>
          <StatTile
            label="Attended"
            value={summary?.overall.attended ?? 0}
            hint="Present"
            icon="checkmark-circle-outline"
            accentColor={Colors.emeraldText}
          />
          <StatTile
            label="Missed"
            value={summary?.overall.missed ?? 0}
            hint="Absent"
            icon="close-circle-outline"
            accentColor={Colors.redText}
          />
          <StatTile
            label="Device Key"
            value={deviceBoundHere ? 'Active' : 'Unbound'}
            hint="Ed25519"
            icon="key-outline"
            accentColor={deviceBoundHere ? Colors.primaryBlue : Colors.amberText}
          />
          <StatTile
            label="Photo Proof"
            value="24h"
            hint="Faculty review"
            icon="camera-outline"
            accentColor={Colors.primaryBlue}
          />
        </View>

        {(!deviceBoundHere || lowAttendanceCourses.length > 0) && (
          <>
            <Text style={styles.sectionTitle}>Action Required</Text>
            <View style={styles.alertsContainer}>
              {!deviceBoundHere && (
                <AlertBanner
                  icon="phone-portrait-outline"
                  iconColor={Colors.amberText}
                  title="Device Binding Required"
                  subtitle="Bind this physical phone in Profile before marking attendance."
                  onPress={() => router.push('/(tabs)/profile')}
                />
              )}
              {lowAttendanceCourses.map((c) => (
                <AlertBanner
                  key={c.batchSubjectId}
                  icon="warning-outline"
                  iconColor={Colors.redText}
                  title={`${c.subjectCode} • ${c.percentage.toFixed(1)}%`}
                  subtitle={`Below ${c.minAttendancePercent}% threshold`}
                />
              ))}
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: 20, paddingBottom: 36 },
  kpiGrid: {
    marginTop: 16,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 12,
  },
  sectionTitle: {
    marginTop: 22,
    marginBottom: 10,
    fontSize: 15,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  alertsContainer: { gap: 10 },
});
