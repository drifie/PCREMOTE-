/**
 * The edge-to-edge 3-column grid (virtualised by row). It scrolls UNDER the fixed translucent header:
 * iOS uses contentInset (so pull-to-refresh appears below the header), web/Android a top padding.
 */
import { useEffect, useMemo, useRef, type ReactElement } from 'react';
import { ActivityIndicator, Animated, Platform, RefreshControl, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { ApiClient, MediaSource } from '@/shared/api';
import { colors } from '@/shared/tokens';
import { GAP, gapBefore, rowLayouts, thumbSource, type GridRow } from '../grid';
import type { MediaItem } from '../types';
import { MediaTile } from './MediaTile';

const INSET = Platform.OS === 'ios';

interface SourceCache {
  api: ApiClient;
  thumbSize: number;
  map: Map<string, MediaSource>;
}

export interface MediaGridProps {
  api: ApiClient;
  rows: GridRow[];
  tile: number;
  thumbSize: 256 | 512;
  onPress: (item: MediaItem) => void;
  /** Height of the fixed header the grid scrolls under. */
  topInset: number;
  bottomInset: number;
  scrollY: Animated.Value;
  refreshing: boolean;
  onRefresh: () => void;
  onEndReached: () => void;
  footer?: ReactElement | null;
  empty?: ReactElement | null;
  onWidth: (width: number) => void;
}

export function MediaGrid({ api, rows, tile, thumbSize, onPress, topInset, bottomInset, scrollY, refreshing, onRefresh, onEndReached, footer, empty, onWidth }: MediaGridProps) {
  const list = useRef<{ scrollToOffset: (p: { offset: number; animated?: boolean }) => void } | null>(null);
  const offset = useRef(INSET ? -topInset : 0);
  const prevInset = useRef(topInset);
  const layouts = useMemo(() => rowLayouts(rows, tile), [rows, tile]);
  // One stable source object per item: memoised tiles don't re-render and expo-image doesn't restart loads. The
  // cache starts over when the client or the thumbnail size changes. Filled lazily while FlatList renders rows.
  const sources = useRef<SourceCache | null>(null);
  const sourceFor = (item: MediaItem) => {
    let cache = sources.current;
    if (!cache || cache.api !== api || cache.thumbSize !== thumbSize) {
      cache = { api, thumbSize, map: new Map() };
      sources.current = cache;
    }
    let src = cache.map.get(item.thumbUrl);
    if (!src) {
      src = thumbSource(api, item, thumbSize);
      cache.map.set(item.thumbUrl, src);
    }
    return src;
  };
  const pad = INSET ? 0 : topInset;

  // iOS: when the measured header height differs from the first estimate, keep the grid's top row just below it.
  useEffect(() => {
    if (!INSET || prevInset.current === topInset) return;
    if (offset.current <= -prevInset.current + 1) list.current?.scrollToOffset({ offset: -topInset, animated: false });
    prevInset.current = topInset;
  }, [topInset]);

  // Native-driven scroll position for the header edge, plus a JS listener that remembers the offset for the effect above.
  // eslint-disable-next-line react-hooks/refs -- false positive: Animated.event only stores the listener and calls it on scroll events, never during render
  const onScroll = Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
    useNativeDriver: true,
    listener: (e: { nativeEvent: { contentOffset: { y: number } } }) => {
      offset.current = e.nativeEvent.contentOffset.y;
    },
  });

  return (
    <View style={styles.fill} onLayout={(e: LayoutChangeEvent) => onWidth(e.nativeEvent.layout.width)}>
      <Animated.FlatList
        ref={list as never}
        data={rows}
        keyExtractor={(r) => r.key}
        renderItem={({ item: row, index }) => (
          <View style={[styles.row, { marginTop: gapBefore(rows, index) }]}>
            {row.items.map((item, i) => (
              <MediaTile key={item.id} item={item} source={sourceFor(item)} size={tile} label={i === 0 ? row.label : null} spokenDay={i === 0 ? row.day : null} onPress={onPress} />
            ))}
          </View>
        )}
        getItemLayout={(_, index) => ({ length: layouts[index]?.length ?? tile, offset: (layouts[index]?.offset ?? 0) + pad, index })}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={9}
        removeClippedSubviews={Platform.OS !== 'web'}
        onEndReached={onEndReached}
        onEndReachedThreshold={1.5}
        ListEmptyComponent={(empty ?? undefined) as never}
        ListFooterComponent={(footer ?? undefined) as never}
        contentInset={INSET ? { top: topInset } : undefined}
        contentOffset={INSET ? { x: 0, y: -topInset } : undefined}
        scrollIndicatorInsets={INSET ? { top: topInset } : undefined}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ paddingTop: pad, paddingBottom: bottomInset }}
        onScroll={onScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.text3}
            colors={[colors.accent]}
            // iOS: contentInset already places the spinner under the header; Fabric also applies progressViewOffset
            // there (bounds.origin.y = -offset), which would push it down a second time. Android/web need it.
            progressViewOffset={INSET ? undefined : topInset}
          />
        }
        testID="media-grid"
      />
    </View>
  );
}

/** "Loading more…" spinner under the last row. */
export function GridFooterSpinner() {
  return (
    <View style={styles.footer} testID="media-loading-more">
      <ActivityIndicator color={colors.text3} accessibilityLabel="Loading more" />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', gap: GAP },
  footer: { paddingVertical: 24, alignItems: 'center' },
});
