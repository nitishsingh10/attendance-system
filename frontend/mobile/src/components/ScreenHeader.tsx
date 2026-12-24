import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';

interface ScreenHeaderProps {
  name: string;
  batchCode?: string;
  rollNumber?: string;
  ready: boolean;
}

export function ScreenHeader({ name, batchCode, rollNumber, ready }: ScreenHeaderProps) {
  const initial = (name || 'S').slice(0, 1).toUpperCase();

  return (
    <View>
      <View style={styles.topRow}>
        <View>
          <Text style={styles.greeting}>Welcome back</Text>
          <Text style={styles.name}>{name}</Text>
        </View>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{initial}</Text>
        </View>
      </View>

      <View style={styles.pillsRow}>
        {(batchCode || rollNumber) && (
          <View style={styles.pill}>
            <Ionicons name="school-outline" size={13} color={Colors.textPrimary} />
            <Text style={styles.pillText}>
              {[batchCode, rollNumber].filter(Boolean).join(' • ')}
            </Text>
          </View>
        )}
        <View style={styles.pill}>
          <Ionicons
            name={ready ? 'shield-checkmark' : 'shield-outline'}
            size={13}
            color={ready ? Colors.emeraldText : Colors.amberText}
          />
          <Text style={styles.pillText}>{ready ? 'Verified' : 'Setup Needed'}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  greeting: { fontSize: 12, color: Colors.textSecondary, fontWeight: '500' },
  name: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary, marginTop: 2 },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: Colors.heroNavy,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  pillsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  pillText: { fontSize: 12, fontWeight: '600', color: Colors.textPrimary },
});
