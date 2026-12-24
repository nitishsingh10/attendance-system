import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';

interface StatTileProps {
  label: string;
  value: string | number;
  hint: string;
  icon: keyof typeof Ionicons.glyphMap;
  accentColor?: string;
}

export function StatTile({
  label,
  value,
  hint,
  icon,
  accentColor = Colors.textPrimary,
}: StatTileProps) {
  return (
    <View style={styles.tile}>
      <View style={styles.row}>
        <Text style={styles.label}>{label}</Text>
        <Ionicons name={icon} size={15} color={accentColor} />
      </View>
      <Text style={[styles.value, { color: accentColor }]}>{value}</Text>
      <Text style={styles.hint}>{hint}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    width: '48%',
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 16,
    padding: 14,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { fontSize: 12, color: Colors.textSecondary, fontWeight: '500' },
  value: { marginTop: 8, fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] },
  hint: { marginTop: 3, fontSize: 11, color: Colors.textSecondary },
});
