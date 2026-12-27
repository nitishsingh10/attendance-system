import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';

interface HeroAttendanceCardProps {
  percentage: number;
  attended: number;
  totalSessions: number;
  readyToMark: boolean;
  ctaLabel: string;
  onPressCta: () => void;
}

export function HeroAttendanceCard({
  percentage,
  attended,
  totalSessions,
  readyToMark,
  ctaLabel,
  onPressCta,
}: HeroAttendanceCardProps) {
  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <Text style={styles.label}>Overall Attendance</Text>
        <View style={styles.badge}>
          <View
            style={[styles.dot, { backgroundColor: readyToMark ? '#10B981' : '#F59E0B' }]}
          />
          <Text style={styles.badgeText}>{readyToMark ? 'READY' : 'SETUP'}</Text>
        </View>
      </View>

      <Text style={styles.percent}>{percentage.toFixed(1)}%</Text>
      <Text style={styles.sub}>
        {attended} / {totalSessions} classes attended
      </Text>

      <View style={styles.track}>
        <View
          style={[
            styles.fill,
            {
              width: `${Math.min(100, Math.max(0, percentage))}%`,
              backgroundColor:
                percentage >= 75 ? '#10B981' : percentage >= 65 ? '#F59E0B' : '#EF4444',
            },
          ]}
        />
      </View>

      <TouchableOpacity style={styles.ctaBtn} activeOpacity={0.85} onPress={onPressCta}>
        <Ionicons name="qr-code-outline" size={18} color={Colors.heroNavy} />
        <Text style={styles.ctaText}>{ctaLabel}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 16,
    backgroundColor: Colors.heroNavy,
    borderRadius: 22,
    padding: 20,
  },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { color: '#CBD5E1', fontSize: 13, fontWeight: '500' },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: Colors.heroIndigo,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  badgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700', letterSpacing: 0.4 },
  percent: {
    marginTop: 12,
    fontSize: 40,
    fontWeight: '800',
    color: '#FFFFFF',
    fontVariant: ['tabular-nums'],
  },
  sub: { marginTop: 4, fontSize: 12, color: '#CBD5E1' },
  track: {
    marginTop: 12,
    height: 6,
    borderRadius: 3,
    backgroundColor: Colors.heroIndigo,
    overflow: 'hidden',
  },
  fill: { height: '100%', borderRadius: 3 },
  ctaBtn: {
    marginTop: 18,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  ctaText: { color: Colors.heroNavy, fontSize: 14, fontWeight: '700' },
});
