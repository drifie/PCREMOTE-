/**
 * 16:9 live screen preview hero: GET /api/pc/screen (JPEG, auth headers via api.media), refreshed every ~10 s while
 * the PC tab is on screen, with a glass "Live · 5s ago" chip. Tap → full-screen Screen Peek.
 * The previous frame stays visible while the next one loads (expo-image keeps it — no recyclingKey).
 */
import { Image, type ImageLoadEventData } from 'expo-image';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatAgo, Glass, Icon } from '@/core/ui';
import { useApi } from '@/shared/api';
import { colors, layout, radius } from '@/shared/tokens';
import { POLL, PREVIEW_MAX_WIDTH } from '../keys';
import { useClock } from '../hooks/useClock';
import { useNow } from '../hooks/useNow';

export interface ScreenPreviewProps {
  /** Refresh only while the tab is on screen. */
  active: boolean;
  /** Bump to fetch a new frame now (pull-to-refresh). */
  refreshKey?: number;
  onPress?: () => void;
  testID?: string;
}

/** Wider than this (multi-monitor) → letterbox instead of cropping. */
const WIDE = 2.1;
/** A frame requested less than this long ago is still fresh enough when the tab regains focus. */
const FRESH_MS = 1000;

export function ScreenPreview({ active, refreshKey = 0, onPress, testID = 'screen-preview' }: ScreenPreviewProps) {
  const api = useApi();
  // New frame on an interval while visible, and right away when the tab comes back after a while (on first mount the
  // initial stamp is reused — no second capture). `newFrame()` asks for one now.
  const [stamp, newFrame] = useClock(POLL.screenMs, active, FRESH_MS);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [wide, setWide] = useState(false);
  const now = useNow(1000, active && loadedAt !== null);

  // Pull-to-refresh: push the bump into the stamp clock (an external store — no setState here).
  useEffect(() => {
    if (refreshKey > 0) newFrame();
  }, [refreshKey, newFrame]);

  const source = useMemo(() => api.media('/api/pc/screen', { maxWidth: PREVIEW_MAX_WIDTH, t: stamp }), [api, stamp]);

  const onLoad = useCallback((e: ImageLoadEventData) => {
    setLoadedAt(Date.now());
    setFailed(false);
    const { width, height } = e.source ?? { width: 0, height: 0 };
    setWide(height > 0 && width / height > WIDE);
  }, []);
  const onError = useCallback(() => setFailed(true), []);
  const retry = useCallback(() => {
    setFailed(false);
    newFrame();
  }, [newFrame]);

  const showPlaceholder = loadedAt === null;
  const ago = loadedAt !== null ? formatAgo(loadedAt, Math.max(now, loadedAt)) : null;
  const chip = loadedAt === null ? null : failed ? `Paused · ${ago}` : `Live · ${ago}`;
  const label = loadedAt === null ? (failed ? 'PC screen unavailable' : 'PC screen, loading') : `PC screen, ${failed ? 'not updating, last frame' : 'updated'} ${ago}`;

  return (
    <Pressable
      onPress={showPlaceholder && failed ? retry : onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={showPlaceholder && failed ? 'Tries again' : 'Opens the live screen'}
      testID={testID}
      style={({ pressed }) => [styles.wrap, { opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.985 : 1 }] }]}
    >
      <View style={[styles.frame, wide && styles.frameWide]}>
        <Image
          source={source}
          style={StyleSheet.absoluteFill}
          contentFit={wide ? 'contain' : 'cover'}
          cachePolicy="none"
          transition={loadedAt === null ? 250 : 0}
          onLoad={onLoad}
          onError={onError}
          accessible={false}
          testID="screen-preview-image"
        />
        {showPlaceholder ? (
          <View style={styles.placeholder} testID={failed ? 'screen-preview-error' : 'screen-preview-loading'}>
            <Icon name="display" size={30} color={colors.text3} />
            {failed ? (
              <>
                <Text style={styles.placeholderTitle}>Screen unavailable</Text>
                <Text style={styles.placeholderText}>The PC may be locked or asleep. Tap to try again.</Text>
              </>
            ) : null}
          </View>
        ) : null}
        {chip ? (
          <Glass radius={9} style={styles.chip} testID="screen-preview-chip">
            <Text style={styles.chipText} numberOfLines={1}>
              {chip}
            </Text>
          </Glass>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: layout.side },
  frame: { aspectRatio: 16 / 9, borderRadius: radius.card, overflow: 'hidden', backgroundColor: colors.fill },
  frameWide: { backgroundColor: '#1C1E24' },
  placeholder: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 6 },
  placeholderTitle: { fontSize: 15, fontWeight: '600', color: colors.text, marginTop: 4 },
  placeholderText: { fontSize: 13, lineHeight: 18, color: colors.text2, textAlign: 'center' },
  chip: { position: 'absolute', left: 10, bottom: 10, paddingHorizontal: 10, paddingVertical: 5 },
  chipText: { fontSize: 12, fontWeight: '500', color: colors.text, fontVariant: ['tabular-nums'] },
});
