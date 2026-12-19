/** Small shared viewer pieces: chrome fade, the blurred ambient backdrop, and calm states drawn on black. */
import { Image } from 'expo-image';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, StyleSheet, Text, View } from 'react-native';
import { Icon, PillButton, type IconName } from '@/core/ui';
import type { MediaSource } from '@/shared/api';

/** Animated opacity that follows `visible` (200 ms fade, native driver). */
export function useFade(visible: boolean): Animated.Value {
  const [value] = useState(() => new Animated.Value(visible ? 1 : 0));
  useEffect(() => {
    Animated.timing(value, { toValue: visible ? 1 : 0, duration: 200, useNativeDriver: true }).start();
  }, [visible, value]);
  return value;
}

/** Blurred, darkened copy of the picture filling the screen behind a video (design: warm ambient glow). */
export function AmbientBackdrop({ source }: { source: MediaSource }) {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" testID="media-ambient">
      <Image
        source={{ uri: source.uri, headers: source.headers }}
        style={[StyleSheet.absoluteFill, styles.ambientImage]}
        contentFit="cover"
        blurRadius={60}
        cachePolicy="memory-disk"
        accessible={false}
      />
      <View style={[StyleSheet.absoluteFill, styles.ambientShade]} />
    </View>
  );
}

/** Centred spinner with an optional caption, on dark. */
export function DarkLoading({ label, testID }: { label?: string; testID?: string }) {
  return (
    <View style={styles.center} pointerEvents="none" testID={testID ?? 'media-viewer-loading'} accessibilityLiveRegion="polite">
      <View style={styles.spinnerDisc}>
        <ActivityIndicator color="#FFFFFF" />
      </View>
      {label ? <Text style={styles.caption}>{label}</Text> : null}
    </View>
  );
}

/** Calm message on dark (error / gone) with one action. */
export function DarkMessage({
  icon,
  title,
  message,
  actionLabel,
  onAction,
  busy,
  children,
  testID,
}: {
  icon: IconName;
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
  busy?: boolean;
  children?: ReactNode;
  testID?: string;
}) {
  return (
    <View style={styles.center} testID={testID ?? 'media-viewer-message'}>
      <View style={styles.iconDisc}>
        <Icon name={icon} size={26} color="rgba(255,255,255,0.9)" />
      </View>
      <Text style={styles.title} accessibilityRole="alert">
        {title}
      </Text>
      {message ? <Text style={styles.message}>{message}</Text> : null}
      {actionLabel && onAction ? (
        <PillButton title={actionLabel} onPress={onAction} loading={busy} variant="secondary" size="compact" block={false} style={styles.action} testID="media-viewer-action" />
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  ambientImage: { transform: [{ scale: 1.25 }] },
  ambientShade: { backgroundColor: 'rgba(10,8,6,0.42)' },
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40 },
  spinnerDisc: { width: 52, height: 52, borderRadius: 26, backgroundColor: 'rgba(20,20,24,0.5)', alignItems: 'center', justifyContent: 'center' },
  caption: { marginTop: 12, fontSize: 14, fontWeight: '500', color: 'rgba(255,255,255,0.88)', textAlign: 'center' },
  iconDisc: { width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  title: { fontSize: 17, fontWeight: '600', color: '#FFFFFF', textAlign: 'center' },
  message: { fontSize: 14, lineHeight: 19, color: 'rgba(255,255,255,0.78)', textAlign: 'center', marginTop: 6 },
  action: { marginTop: 16 },
});
