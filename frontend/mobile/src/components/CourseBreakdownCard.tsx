import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';

export interface MobileCourseItem {
  batchSubjectId: string;
  subjectCode: string;
  subjectName: string;
  attended: number;
  missed: number;
  totalSessions: number;
  percentage: number;
  standing: string;
}

export function CourseBreakdownCard({
  course,
  onPress,
}: {
  course: MobileCourseItem;
  onPress?: (course: MobileCourseItem) => void;
}) {
  const barColor =
    course.standing === 'Good'
      ? Colors.emeraldText
      : course.standing === 'Warning'
        ? Colors.amberText
        : course.standing === 'Poor'
          ? Colors.redText
          : Colors.textSecondary;

  const pillBg =
    course.standing === 'Good'
      ? Colors.emeraldBg
      : course.standing === 'Warning'
        ? Colors.amberBg
        : course.standing === 'Poor'
          ? Colors.redBg
          : Colors.slateBadge;

  return (
    <TouchableOpacity
      activeOpacity={0.85}
      disabled={!onPress}
      onPress={() => onPress?.(course)}
      style={styles.card}
    >
      <Text style={styles.subjectName}>{course.subjectName}</Text>

      <View style={styles.pillsRow}>
        <View style={styles.codePill}>
          <Text style={styles.codeText}>{course.subjectCode}</Text>
        </View>
        <View style={[styles.pctPill, { backgroundColor: pillBg }]}>
          <Text style={[styles.pctText, { color: barColor }]}>
            {course.percentage.toFixed(1)}%
          </Text>
        </View>
      </View>

      <View style={styles.progressHeader}>
        <Text style={[styles.standingText, { color: barColor }]}>{course.standing}</Text>
        <Text style={styles.fraction}>
          {course.attended}/{course.totalSessions}
        </Text>
      </View>

      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              backgroundColor: barColor,
              width: `${Math.min(100, Math.max(0, course.percentage))}%`,
            },
          ]}
        />
      </View>

      <View style={styles.statsRow}>
        <View style={[styles.statBox, { backgroundColor: Colors.emeraldBg }]}>
          <Text style={[styles.statNum, { color: Colors.emeraldText }]}>{course.attended}</Text>
          <Text style={[styles.statLbl, { color: Colors.emeraldText }]}>Attended</Text>
        </View>
        <View style={[styles.statBox, { backgroundColor: Colors.redBg }]}>
          <Text style={[styles.statNum, { color: Colors.redText }]}>{course.missed}</Text>
          <Text style={[styles.statLbl, { color: Colors.redText }]}>Missed</Text>
        </View>
      </View>

      {onPress && (
        <View style={styles.footerRow}>
          <Text style={styles.footerText}>Tap to view session history</Text>
          <Ionicons name="arrow-forward" size={14} color={Colors.textSecondary} />
        </View>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
  },
  subjectName: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary },
  pillsRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  codePill: {
    backgroundColor: Colors.slateBadge,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  codeText: { fontSize: 12, fontWeight: '600', color: Colors.textPrimary },
  pctPill: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  pctText: { fontSize: 12, fontWeight: '700' },
  progressHeader: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 14 },
  standingText: { fontSize: 12, fontWeight: '600' },
  fraction: { fontSize: 12, color: Colors.textSecondary, fontVariant: ['tabular-nums'] },
  progressTrack: {
    height: 7,
    borderRadius: 4,
    backgroundColor: Colors.slateBadge,
    marginTop: 6,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 4 },
  statsRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  statBox: { flex: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  statNum: { fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] },
  statLbl: { fontSize: 11, fontWeight: '500', marginTop: 2 },
  footerRow: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: Colors.slateBadge,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  footerText: { fontSize: 12, fontWeight: '500', color: Colors.textSecondary },
});
