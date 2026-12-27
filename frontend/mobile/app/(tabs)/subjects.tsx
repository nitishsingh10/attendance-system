import React, { useEffect, useState, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  RefreshControl,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';
import { mobileFetch } from '@/services/api';
import { CourseBreakdownCard, MobileCourseItem } from '@/components/CourseBreakdownCard';

interface SubjectHistoryItem {
  sessionId: string;
  startedAt: string;
  classroom: string;
  attendanceStatus: string;
  reviewNotes: string | null;
}

export default function MobileSubjectsScreen() {
  const [courses, setCourses] = useState<MobileCourseItem[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const [selected, setSelected] = useState<MobileCourseItem | null>(null);
  const [history, setHistory] = useState<SubjectHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await mobileFetch<{ courses: MobileCourseItem[] }>('/api/v1/student/dashboard');
      setCourses(res.courses);
    } catch {
      // Handled gracefully
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const openDetails = async (course: MobileCourseItem) => {
    setSelected(course);
    setLoadingHistory(true);
    try {
      const res = await mobileFetch<{ history: SubjectHistoryItem[] }>(
        `/api/v1/student/subjects/${course.batchSubjectId}/history`
      );
      setHistory(res.history);
    } catch {
      setHistory([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <View style={styles.headerRow}>
          <Text style={styles.title}>Course Breakdown</Text>
          <Text style={styles.count}>{courses.length} courses</Text>
        </View>

        {courses.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>No subjects assigned to your batch yet.</Text>
          </View>
        ) : (
          courses.map((c) => (
            <CourseBreakdownCard key={c.batchSubjectId} course={c} onPress={openDetails} />
          ))
        )}
      </ScrollView>

      {/* Session-by-Session History Modal */}
      <Modal
        visible={Boolean(selected)}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setSelected(null)}
      >
        <SafeAreaView style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.modalCode}>{selected?.subjectCode}</Text>
              <Text style={styles.modalTitle}>{selected?.subjectName}</Text>
            </View>
            <TouchableOpacity onPress={() => setSelected(null)} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color={Colors.textPrimary} />
            </TouchableOpacity>
          </View>

          {loadingHistory ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={Colors.heroNavy} />
            </View>
          ) : history.length === 0 ? (
            <View style={styles.center}>
              <Text style={styles.emptyText}>No sessions conducted for this subject yet.</Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.historyList}>
              {history.map((item) => {
                const isApproved = item.attendanceStatus === 'approved';
                const isPending =
                  item.attendanceStatus === 'flagged' || item.attendanceStatus === 'pending';
                const badgeBg = isApproved
                  ? Colors.emeraldBg
                  : isPending
                    ? Colors.amberBg
                    : Colors.redBg;
                const badgeTxt = isApproved
                  ? Colors.emeraldText
                  : isPending
                    ? Colors.amberText
                    : Colors.redText;

                return (
                  <View key={item.sessionId} style={styles.historyRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.historyDate}>
                        {new Date(item.startedAt).toLocaleString()}
                      </Text>
                      <Text style={styles.historyRoom}>{item.classroom}</Text>
                    </View>
                    <View style={[styles.statusBadge, { backgroundColor: badgeBg }]}>
                      <Text style={[styles.statusBadgeText, { color: badgeTxt }]}>
                        {item.attendanceStatus.toUpperCase()}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          )}
        </SafeAreaView>
      </Modal>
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
    marginBottom: 14,
  },
  title: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  count: { fontSize: 13, color: Colors.textSecondary },
  emptyCard: {
    backgroundColor: Colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: Colors.border,
    padding: 24,
    alignItems: 'center',
  },
  emptyText: { fontSize: 13, color: Colors.textSecondary },
  modalContainer: { flex: 1, backgroundColor: Colors.background },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 20,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  modalCode: { fontSize: 12, fontWeight: '700', color: Colors.primaryBlue },
  modalTitle: { fontSize: 17, fontWeight: '700', color: Colors.textPrimary, marginTop: 2 },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Colors.slateBadge,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  historyList: { padding: 20, gap: 10 },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 14,
    padding: 14,
  },
  historyDate: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
  historyRoom: { fontSize: 12, color: Colors.textSecondary, marginTop: 2 },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 },
  statusBadgeText: { fontSize: 11, fontWeight: '700' },
});
