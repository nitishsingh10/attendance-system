import React, { useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Ionicons } from '@expo/vector-icons';

export const LENS_ULTRAWIDE = 'builtInUltraWideCamera';
export const LENS_WIDE = 'builtInWideAngleCamera';
export const LENS_TELEPHOTO = 'builtInTelephotoCamera';

interface PinchZoomWrapperProps {
  zoom: number;
  onChangeZoom: (z: number) => void;
  children: React.ReactNode;
}

/**
 * Wraps CameraView with two-finger pinch-to-zoom without interfering with barcode detection.
 */
export function PinchZoomContainer({ zoom, onChangeZoom, children }: PinchZoomWrapperProps) {
  const startZoomRef = useRef(zoom);

  const pinch = Gesture.Pinch()
    .runOnJS(true)
    .onBegin(() => {
      startZoomRef.current = zoom;
    })
    .onUpdate((e) => {
      // Map logarithmic pinch scale smoothly onto [0, 1] normalized zoom
      const delta = (e.scale - 1) * 0.35;
      const next = Math.max(0, Math.min(1, Number((startZoomRef.current + delta).toFixed(3))));
      onChangeZoom(next);
    });

  return (
    <GestureDetector gesture={pinch}>
      <View style={styles.flexOne}>{children}</View>
    </GestureDetector>
  );
}

interface CameraControlsOverlayProps {
  zoom: number;
  onChangeZoom: (nextZoom: number) => void;
  selectedLens: string;
  availableLenses: string[];
  onSelectLens: (lens: string) => void;
  facing: 'front' | 'back';
  onFlipCamera?: () => void;
}

/**
 * Floating camera zoom & dual-camera lens switcher overlay:
 * - Supports '-' / '+' fine zoom stepping
 * - Preset zoom & lens chips: 0.5x (Ultra-Wide when available), 1x (Normal), 2x, 3x
 * - Front / Back camera switch button when permitted
 */
export function CameraControlsOverlay({
  zoom,
  onChangeZoom,
  selectedLens,
  availableLenses,
  onSelectLens,
  facing,
  onFlipCamera,
}: CameraControlsOverlayProps) {
  const hasUltraWide =
    facing === 'back' &&
    (availableLenses.includes(LENS_ULTRAWIDE) || availableLenses.length === 0);

  const isUltraWideActive = selectedLens === LENS_ULTRAWIDE && zoom <= 0.02;
  const activePreset = isUltraWideActive
    ? '0.5x'
    : zoom < 0.07
      ? '1x'
      : zoom < 0.22
        ? '2x'
        : zoom < 0.42
          ? '3x'
          : 'custom';

  const displayScale = isUltraWideActive ? '0.5x' : `${(1 + zoom * 7).toFixed(1)}x`;

  const stepOut = () => {
    if (isUltraWideActive) return;
    if (zoom <= 0.04 && hasUltraWide) {
      onSelectLens(LENS_ULTRAWIDE);
      onChangeZoom(0);
      return;
    }
    onChangeZoom(Math.max(0, Number((zoom - 0.12).toFixed(2))));
  };

  const stepIn = () => {
    if (isUltraWideActive) {
      onSelectLens(LENS_WIDE);
      onChangeZoom(0);
      return;
    }
    onChangeZoom(Math.min(1, Number((zoom + 0.12).toFixed(2))));
  };

  return (
    <View style={styles.wrapper} pointerEvents="box-none">
      <View style={styles.bar}>
        <TouchableOpacity
          style={styles.iconBtn}
          onPress={stepOut}
          accessibilityLabel="Zoom Out"
        >
          <Ionicons name="remove" size={16} color="#FFFFFF" />
        </TouchableOpacity>

        {hasUltraWide && (
          <TouchableOpacity
            style={[styles.chip, activePreset === '0.5x' && styles.chipActive]}
            onPress={() => {
              onSelectLens(LENS_ULTRAWIDE);
              onChangeZoom(0);
            }}
          >
            <Text style={[styles.chipText, activePreset === '0.5x' && styles.chipTextActive]}>
              0.5x
            </Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={[styles.chip, activePreset === '1x' && styles.chipActive]}
          onPress={() => {
            onSelectLens(LENS_WIDE);
            onChangeZoom(0);
          }}
        >
          <Text style={[styles.chipText, activePreset === '1x' && styles.chipTextActive]}>
            1x
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chip, activePreset === '2x' && styles.chipActive]}
          onPress={() => {
            onSelectLens(LENS_WIDE);
            onChangeZoom(0.15);
          }}
        >
          <Text style={[styles.chipText, activePreset === '2x' && styles.chipTextActive]}>
            2x
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chip, activePreset === '3x' && styles.chipActive]}
          onPress={() => {
            onSelectLens(LENS_WIDE);
            onChangeZoom(0.29);
          }}
        >
          <Text style={[styles.chipText, activePreset === '3x' && styles.chipTextActive]}>
            3x
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.iconBtn}
          onPress={stepIn}
          accessibilityLabel="Zoom In"
        >
          <Ionicons name="add" size={16} color="#FFFFFF" />
        </TouchableOpacity>

        <View style={styles.divider} />

        <Text style={styles.readout}>{displayScale}</Text>

        {onFlipCamera && (
          <TouchableOpacity
            style={styles.flipBtn}
            onPress={onFlipCamera}
            accessibilityLabel="Switch Camera"
          >
            <Ionicons name="camera-reverse-outline" size={16} color="#FFFFFF" />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  wrapper: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 14,
    alignItems: 'center',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 4,
  },
  iconBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chip: {
    minWidth: 34,
    height: 28,
    borderRadius: 14,
    paddingHorizontal: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipActive: {
    backgroundColor: '#FFFFFF',
  },
  chipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#E2E8F0',
  },
  chipTextActive: {
    color: '#0F172A',
  },
  divider: {
    width: 1,
    height: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    marginHorizontal: 2,
  },
  readout: {
    fontSize: 11,
    fontWeight: '700',
    color: '#93C5FD',
    minWidth: 30,
    textAlign: 'center',
  },
  flipBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(37, 99, 235, 0.85)',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 2,
  },
});
