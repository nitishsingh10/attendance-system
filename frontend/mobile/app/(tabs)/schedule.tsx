import React, { useCallback, useState } from 'react';
import { View, Text, ScrollView, RefreshControl, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';

interface ScheduleEvent {
  id: string;
  summary: string;
  location: string | null;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  teacherName: string | null;
  classroomCode: string | null;
}

export default function MobileScheduleScreen() {
  const [events, setEvents] = useState<ScheduleEvent[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const loadSchedule = useCallback(async () => {
    try {
      const res = await mobileFetch<{ events: ScheduleEvent[] }>('/api/v1/student/schedule');
      setEvents(res.events || []);
    } catch {
      // Handled gracefully
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadSchedule();
    }, [loadSchedule])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await loadSchedule();
    setRefreshing(false);
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.title}>Class Timetable</Text>
            <Text style={styles.subtitle}>Synced from faculty Google Calendars</Text>
          </View>
          <Text style={styles.count}>{events.length} classes</Text>
        </View>

        {events.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="calendar-outline" size={28} color={Colors.textSecondary} />
            <Text style={styles.emptyTitle}>No classes synced yet</Text>
            <Text style={styles.empty}>
              Ask faculty to sync Google Calendar &amp; link events to your batch subjects.
            </Text>
          </View>
        ) : (
          events.map((ev) => {
            const start = new Date(ev.startTime);
            const end = new Date(ev.endTime);
            return (
              <View key={ev.id} style={styles.card}>
                <View style={styles.topRow}>
                  <View style={styles.codePill}>
                    <Text style={styles.code}>{ev.subjectCode}</Text>
                  </View>
                  <Text style={styles.dateText}>{start.toLocaleDateString()}</Text>
                </View>

                <Text style={styles.summary}>{ev.summary}</Text>

                <View style={styles.metaRow}>
                  <Ionicons name="time-outline" size={14} color={Colors.textSecondary} />
                  <Text style={styles.meta}>
                    {start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} –{' '}
                    {end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </Text>
                </View>

                <View style={styles.metaRow}>
                  <Ionicons name="location-outline" size={14} color={Colors.textSecondary} />
                  <Text style={styles.meta}>
                    {ev.classroomCode ? `Room ${ev.classroomCode}` : ev.location || 'Room TBD'} •{' '}
                    {ev.teacherName || 'Faculty'}
                  </Text>
                </View>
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
  },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  subtitle: { fontSize: 12, color: Colors.textSecondary, marginTop: 2 },
  count: { fontSize: 13, color: Colors.textSecondary, fontWeight: '600' },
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
  codePill: {
    backgroundColor: Colors.slateBadge,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  code: { fontSize: 11, fontWeight: '700', color: Colors.primaryBlue },
  dateText: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },
  summary: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary, marginTop: 8 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  meta: { fontSize: 12, color: Colors.textSecondary },
});
