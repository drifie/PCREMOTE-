/**
 * Floating glass capsule above the tab bar while an upload runs (design: Files in v2-03-files-media.jpg):
 * "Uploading 3 photos   62%" over a cobalt progress line. Tap → stop the upload (confirm). When everything
 * arrived it says "Uploaded 3 photos ✓" for a moment and goes.
 */
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Alert, Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Glass, Icon, useInsets } from '@/core/ui';
import { colors, type } from '@/shared/tokens';
import { percent, uploadedTitle, uploadingTitle } from '../upload/labels';
import { cancelUpload, useUpload } from '../upload/store';

/** The web / native tab pill: 62pt tall, sitting max(bottom inset − 2, 14) above the screen edge (Core GlassTabBar). */
const TAB_PILL = 62;
const GAP = 28;
const HEIGHT = 58;
/** Extra list padding while the capsule shows, so the last rows can scroll clear of it. */
export const CAPSULE_CLEARANCE = HEIGHT + GAP;

export function capsuleBottom(insetBottom: number): number {
  return Math.max(insetBottom - 2, 14) + TAB_PILL + GAP;
}

function confirmStop() {
  const stop = () => cancelUpload();
  if (Platform.OS === 'web') {
    stop();
    return;
  }
  Alert.alert('Stop uploading?', 'Files already sent stay on the PC.', [
    { text: 'Keep Uploading', style: 'cancel' },
    { text: 'Stop', style: 'destructive', onPress: stop },
  ]);
}

export function UploadCapsule() {
  const upload = useUpload();
  const insets = useInsets();
  const [anim] = useState(() => new Animated.Value(0));
  const visible = upload !== null;

  useEffect(() => {
    if (!visible) {
      anim.setValue(0);
      return;
    }
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduce) => {
        if (cancelled) return;
        if (reduce) anim.setValue(1);
        else Animated.spring(anim, { toValue: 1, useNativeDriver: true, damping: 18, stiffness: 200 }).start();
      });
    return () => {
      cancelled = true;
    };
  }, [visible, anim]);

  if (!upload) return null;
  const done = upload.phase === 'done';
  const title = done ? uploadedTitle(upload.count, upload.noun) : uploadingTitle(upload.count, upload.noun);
  const pct = percent(upload.fraction, done);
  const width = `${Math.round((done ? 1 : Math.min(upload.fraction, 0.99)) * 1000) / 10}%` as const;

  return (
    <View pointerEvents="box-none" style={[styles.host, { bottom: capsuleBottom(insets.bottom) }]}>
      <Animated.View
        style={{
          opacity: anim,
          transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }, { scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) }],
        }}
      >
        <Pressable
          onPress={done ? undefined : confirmStop}
          disabled={done}
          accessibilityRole={done ? 'text' : 'button'}
          accessibilityLabel={done ? title : `${title}, ${pct}`}
          accessibilityHint={done ? undefined : 'Double-tap to stop the upload'}
          accessibilityLiveRegion="polite"
          accessibilityValue={done ? undefined : { min: 0, max: 100, now: Math.round(upload.fraction * 100) }}
          testID="upload-capsule"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <Glass radius={HEIGHT / 2} style={styles.capsule}>
            <View style={styles.row}>
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
              {done ? (
                <Icon name="checkmark.circle.fill" size={18} color={colors.green} weight="semibold" testID="upload-done" />
              ) : (
                <Text style={styles.pct} testID="upload-percent">
                  {pct}
                </Text>
              )}
            </View>
            <View style={styles.track}>
              <View style={[styles.fill, { width }]} testID="upload-bar" />
            </View>
          </Glass>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 50 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.985 }] },
  capsule: { width: 300, height: HEIGHT, paddingHorizontal: 22, justifyContent: 'center', gap: 9 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { ...type.secondary, fontWeight: '600', color: colors.text, flexShrink: 1 },
  pct: { ...type.caption, fontWeight: '500', color: colors.text2, fontVariant: ['tabular-nums'] },
  track: { height: 3, borderRadius: 2, backgroundColor: colors.fill, overflow: 'hidden' },
  fill: { height: 3, borderRadius: 2, backgroundColor: colors.accent },
});

/** Extra bottom padding for a scroll view under the capsule (0 when no upload is showing). */
export function useCapsuleClearance(): number {
  return useUpload() ? CAPSULE_CLEARANCE : 0;
}
