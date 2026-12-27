import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';

interface ScheduleEvent {
  id: string;
  summary: string;
  location: string | null;
  startTime: string;
  endTime: string;
  subjectCode: string;
  teacherName: string | null;
  classroomCode: string | null;
}

export default function MobileScheduleScreen() {
  const [events, setEvents] = useState<ScheduleEvent[]>([]);

  useEffect(() => {
    mobileFetch<{ events: ScheduleEvent[] }>('/api/v1/student/schedule')
      .then((res) => setEvents(res.events))
      .catch(() => null);
  }, []);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.title}>Class Schedule</Text>
        <Text style={styles.subtitle}>Synced from faculty Google Calendars</Text>

        {events.length === 0 ? (
          <View style={styles.card}>
            <Text style={styles.empty}>No upcoming scheduled classes synced yet.</Text>
          </View>
        ) : (
          events.map((ev) => (
            <View key={ev.id} style={styles.card}>
              <Text style={styles.code}>{ev.subjectCode}</Text>
              <Text style={styles.summary}>{ev.summary}</Text>
              <Text style={styles.meta}>{new Date(ev.startTime).toLocaleString()}</Text>
              <Text style={styles.meta}>
                {ev.classroomCode ? `Room ${ev.classroomCode}` : ev.location || 'Room TBD'} •{' '}
                {ev.teacherName || 'Faculty'}
              </Text>
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  scroll: { padding: 20 },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  subtitle: { fontSize: 12, color: Colors.textSecondary, marginTop: 2, marginBottom: 16 },
  card: {
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 14,
    padding: 16,
    marginBottom: 12,
  },
  code: { fontSize: 11, fontWeight: '700', color: Colors.primaryBlue },
  summary: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary, marginTop: 4 },
  meta: { fontSize: 12, color: Colors.textSecondary, marginTop: 4 },
  empty: { fontSize: 13, color: Colors.textSecondary, textAlign: 'center' },
});
