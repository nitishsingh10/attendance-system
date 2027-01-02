import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Alert,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';
import { API_URL, mobileFetch } from '@/services/api';
import { useMobileAuth } from '@/context/MobileAuthContext';

interface ScheduleEvent {
  id: string;
  summary: string;
  description?: string | null;
  location: string | null;
  startTime: string;
  endTime: string;
  isAllDay?: boolean;
  source?: 'admin_schedule' | 'faculty_class' | 'student_calendar';
  scheduleStatus?: 'scheduled' | 'rescheduled' | 'cancelled';
  subjectCode: string | null;
  subjectName: string | null;
  teacherName: string | null;
  classroomCode: string | null;
}

interface ScheduleResponse {
  calendarConnected: boolean;
  lastSyncedAt: string | null;
  events: ScheduleEvent[];
}

export default function MobileScheduleScreen() {
  const { completeExternalLogin } = useMobileAuth();
  const [events, setEvents] = useState<ScheduleEvent[]>([]);
  const [calendarConnected, setCalendarConnected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const loadSchedule = useCallback(async () => {
    try {
      const res = await mobileFetch<ScheduleResponse>('/api/v1/student/schedule');
      setEvents(res.events || []);
      setCalendarConnected(Boolean(res.calendarConnected));
    } catch {
      // Handled gracefully
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadSchedule();
    }, [loadSchedule])
  );

  const syncNow = async () => {
    setSyncing(true);
    try {
      const res = await mobileFetch<ScheduleResponse & { syncedCount?: number }>(
        '/api/v1/student/calendar/sync',
        { method: 'POST' }
      );
      setEvents(res.events || []);
      setCalendarConnected(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to sync Google Calendar.';
      if (msg.toLowerCase().includes('not connected') || msg.includes('401')) {
        await connectCalendar();
      } else {
        Alert.alert('Sync Failed', msg);
      }
    } finally {
      setSyncing(false);
    }
  };

  const connectCalendar = async () => {
    setSyncing(true);
    try {
      const returnUrl = Linking.createURL('auth-callback');
      const authUrl = `${API_URL}/api/v1/auth/google/mobile-start?includeCalendar=true&returnUrl=${encodeURIComponent(
        returnUrl
      )}`;

      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.location.href = authUrl;
        return;
      }

      const result = await WebBrowser.openAuthSessionAsync(authUrl, returnUrl);
      if (result.type !== 'success' || !result.url) return;

      const parsed = Linking.parse(result.url);
      if (parsed.queryParams?.error) {
        Alert.alert('Calendar Connection Failed', String(parsed.queryParams.error));
        return;
      }

      const token = parsed.queryParams?.token;
      if (token) {
        await completeExternalLogin(String(token));
      }

      const synced = await mobileFetch<ScheduleResponse>('/api/v1/student/calendar/sync', {
        method: 'POST',
      });
      setEvents(synced.events || []);
      setCalendarConnected(true);
    } catch (err) {
      Alert.alert(
        'Calendar Error',
        err instanceof Error ? err.message : 'Could not connect Google Calendar.'
      );
    } finally {
      setSyncing(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    if (calendarConnected) {
      try {
        const res = await mobileFetch<ScheduleResponse>('/api/v1/student/calendar/sync', {
          method: 'POST',
        });
        setEvents(res.events || []);
        setCalendarConnected(true);
      } catch {
        await loadSchedule();
      }
    } else {
      await loadSchedule();
    }
    setRefreshing(false);
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Timetable</Text>
            <Text style={styles.subtitle}>
              {calendarConnected
                ? 'Synced with your Google Calendar & batch classes'
                : 'Classes & personal Google Calendar schedules'}
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.syncBtn, !calendarConnected && styles.connectBtn]}
            disabled={syncing}
            onPress={calendarConnected ? syncNow : connectCalendar}
          >
            {syncing ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <>
                <Ionicons
                  name={calendarConnected ? 'refresh' : 'calendar-outline'}
                  size={14}
                  color="#FFFFFF"
                />
                <Text style={styles.syncBtnText}>
                  {calendarConnected ? 'Sync' : 'Connect'}
                </Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {events.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="calendar-outline" size={28} color={Colors.textSecondary} />
            <Text style={styles.emptyTitle}>No schedules found yet</Text>
            <Text style={styles.empty}>
              {calendarConnected
                ? 'No upcoming events on your Google Calendar for the next 30 days.'
                : 'Connect your Google Calendar above to load all your events & classes into the timetable.'}
            </Text>
          </View>
        ) : (
          events.map((ev) => {
            const start = new Date(ev.startTime);
            const end = new Date(ev.endTime);
            const isClass =
              ev.source === 'faculty_class' || ev.source === 'admin_schedule';
            const isCancelled = ev.scheduleStatus === 'cancelled';
            const isRescheduled = ev.scheduleStatus === 'rescheduled';
            return (
              <View
                key={ev.id}
                style={[styles.card, isCancelled && styles.cancelledCard]}
              >
                <View style={styles.topRow}>
                  <View style={styles.pillGroup}>
                    <View style={[styles.codePill, isClass ? styles.classPill : styles.calPill]}>
                      <Text style={[styles.code, !isClass && styles.calCode]}>
                        {isClass ? ev.subjectCode || 'CLASS' : 'CALENDAR'}
                      </Text>
                    </View>
                    {isRescheduled && (
                      <View style={[styles.codePill, styles.rescheduledPill]}>
                        <Text style={styles.rescheduledCode}>RESCHEDULED</Text>
                      </View>
                    )}
                    {isCancelled && (
                      <View style={[styles.codePill, styles.cancelledPill]}>
                        <Text style={styles.cancelledCode}>CANCELLED</Text>
                      </View>
                    )}
                  </View>
                  <Text style={styles.dateText}>{start.toLocaleDateString()}</Text>
                </View>

                <Text style={[styles.summary, isCancelled && styles.cancelledTitle]}>
                  {ev.summary}
                </Text>

                <View style={styles.metaRow}>
                  <Ionicons name="time-outline" size={14} color={Colors.textSecondary} />
                  <Text style={styles.meta}>
                    {ev.isAllDay
                      ? 'All day'
                      : `${start.toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })} – ${end.toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}`}
                  </Text>
                </View>

                {(ev.classroomCode || ev.location || ev.teacherName) && (
                  <View style={styles.metaRow}>
                    <Ionicons name="location-outline" size={14} color={Colors.textSecondary} />
                    <Text style={styles.meta} numberOfLines={1}>
                      {ev.classroomCode
                        ? `Room ${ev.classroomCode}`
                        : ev.location || 'Location not specified'}
                      {ev.teacherName ? ` • ${ev.teacherName}` : ''}
                    </Text>
                  </View>
                )}
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: 20, paddingBottom: 32 },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
    gap: 12,
  },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  subtitle: { fontSize: 12, color: Colors.textSecondary, marginTop: 2 },
  syncBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: Colors.heroNavy,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  connectBtn: {
    backgroundColor: Colors.primaryBlue,
  },
  syncBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  emptyCard: {
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 16,
    padding: 28,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary },
  empty: { fontSize: 12, color: Colors.textSecondary, textAlign: 'center', lineHeight: 18 },
  card: {
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
  },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  pillGroup: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  codePill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  classPill: { backgroundColor: Colors.slateBadge },
  calPill: { backgroundColor: '#EEF2FF' },
  rescheduledPill: { backgroundColor: Colors.amberBg },
  cancelledPill: { backgroundColor: Colors.redBg },
  code: { fontSize: 11, fontWeight: '700', color: Colors.primaryBlue },
  calCode: { color: '#4338CA' },
  rescheduledCode: { fontSize: 10, fontWeight: '700', color: Colors.amberText },
  cancelledCode: { fontSize: 10, fontWeight: '700', color: Colors.redText },
  cancelledCard: { borderColor: '#FECACA', backgroundColor: '#FEF2F2' },
  cancelledTitle: { textDecorationLine: 'line-through', opacity: 0.7 },
  dateText: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },
  summary: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary, marginTop: 8 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  meta: { fontSize: 12, color: Colors.textSecondary, flex: 1 },
});
