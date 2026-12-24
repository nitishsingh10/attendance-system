import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/theme/colors';

interface AlertBannerProps {
  icon: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  title: string;
  subtitle: string;
  onPress?: () => void;
}

export function AlertBanner({ icon, iconColor, title, subtitle, onPress }: AlertBannerProps) {
  const Wrapper = onPress ? TouchableOpacity : View;
  return (
    <Wrapper style={styles.card} onPress={onPress}>
      <Ionicons name={icon} size={19} color={iconColor} />
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.subtitle}>{subtitle}</Text>
      </View>
      {onPress && <Ionicons name="chevron-forward" size={16} color={Colors.textSecondary} />}
    </Wrapper>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 14,
    padding: 14,
  },
  title: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
  subtitle: { marginTop: 2, fontSize: 12, color: Colors.textSecondary },
});
