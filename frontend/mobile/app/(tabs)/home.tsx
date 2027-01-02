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

interface CampusAnnouncement {
  id: string;
  title: string;
  message: string;
  priority: 'normal' | 'important' | 'urgent';
  isPinned: boolean;
  createdAt: string;
}

export default function MobileHomeScreen() {
  const { user, profile, mlSettings, deviceBoundHere, refresh } = useMobileAuth();
  const router = useRouter();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [announcements, setAnnouncements] = useState<CampusAnnouncement[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const loadDashboard = useCallback(async () => {
    try {
      const [res, annRes] = await Promise.all([
        mobileFetch<DashboardSummary>('/api/v1/student/dashboard'),
        mobileFetch<{ announcements: CampusAnnouncement[] }>('/api/v1/student/announcements'),
      ]);
      setSummary(res);
      setAnnouncements(annRes.announcements || []);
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

  const mlRequired = mlSettings.mlVerificationEnabled;
  const faceReady = Boolean(
    !mlRequired || profile?.faceEnrolled || profile?.alternativeVerificationMode
  );
  const readyToMark = deviceBoundHere && faceReady;

  const lowAttendanceCourses = (summary?.courses || []).filter(
    (c) => c.standing === 'Poor' || c.standing === 'Warning'
  );

  const ctaLabel = !deviceBoundHere
    ? 'Register This Device'
    : !faceReady
      ? 'Complete Face Setup'
      : 'Scan QR & Mark Attendance';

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
            else if (!faceReady) router.push('/enroll-face');
            else router.push('/mark-attendance');
          }}
        />

        <View style={styles.kpiGrid}>
          <StatTile
            label="Attended"
            value={summary?.overall.attended ?? 0}
            hint="Approved"
            icon="checkmark-circle-outline"
            accentColor={Colors.emeraldText}
          />
          <StatTile
            label="Missed"
            value={summary?.overall.missed ?? 0}
            hint="Unverified"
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
            label="Face ID"
            value={
              profile?.faceEnrolled
                ? 'Enrolled'
                : profile?.alternativeVerificationMode
                  ? 'Manual'
                  : mlRequired
                    ? 'Pending'
                    : 'Photo Mode'
            }
            hint={mlRequired ? 'Encrypted' : 'Live Proof'}
            icon="scan-outline"
            accentColor={faceReady ? Colors.emeraldText : Colors.amberText}
          />
        </View>

        {announcements.length > 0 && (
          <>
            <Text style={styles.sectionTitle}>Campus Announcements</Text>
            <View style={styles.alertsContainer}>
              {announcements.slice(0, 3).map((ann) => (
                <AlertBanner
                  key={ann.id}
                  icon={
                    ann.priority === 'urgent'
                      ? 'alert-circle-outline'
                      : ann.priority === 'important'
                        ? 'megaphone-outline'
                        : 'notifications-outline'
                  }
                  iconColor={
                    ann.priority === 'urgent'
                      ? Colors.redText
                      : ann.priority === 'important'
                        ? Colors.amberText
                        : Colors.primaryBlue
                  }
                  title={ann.title}
                  subtitle={ann.message}
                />
              ))}
            </View>
          </>
        )}

        {(!deviceBoundHere || !faceReady || lowAttendanceCourses.length > 0) && (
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
              {!faceReady && (
                <AlertBanner
                  icon="scan-outline"
                  iconColor={Colors.primaryBlue}
                  title="Facial Enrollment Pending"
                  subtitle="Capture your encrypted face template in 10 seconds."
                  onPress={() => router.push('/enroll-face')}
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
