/**
 * One photo, full screen on black: the gallery thumbnail shows at once, the original (`/original`) replaces it.
 * iPhone: pinch to zoom (native UIScrollView zoom, up to 4×), double-tap to zoom in on that spot / back out.
 * Single tap toggles the viewer chrome.
 */
import { Image } from 'expo-image';
import { memo, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance } from 'react-native';
import type { ApiClient } from '@/shared/api';
import { originalSource, thumbSource } from '../grid';
import type { MediaItem } from '../types';
import { DarkLoading, DarkMessage } from './parts';

const MAX_ZOOM = 4;
const DOUBLE_TAP_ZOOM = 2.5;
const DOUBLE_TAP_MS = 260;
const ZOOM = Platform.OS === 'ios';

export interface PhotoPageProps {
  api: ApiClient;
  item: MediaItem;
  width: number;
  height: number;
  onTap: () => void;
  /** Zoomed in or back to fit — the pager stops swiping while zoomed. */
  onZoomChange?: (zoomed: boolean) => void;
}

function PhotoPageImpl({ api, item, width, height, onTap, onZoomChange }: PhotoPageProps) {
  const scroll = useRef<ScrollViewInstance>(null);
  const zoomed = useRef(false);
  const lastTap = useRef<{ at: number; timer: ReturnType<typeof setTimeout> | null }>({ at: 0, timer: null });
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Drop a pending single-tap when the page goes away.
  useEffect(() => () => {
    if (lastTap.current.timer) clearTimeout(lastTap.current.timer);
  }, []);

  const original = originalSource(api, item);
  const thumb = thumbSource(api, item, 512);

  const setZoomed = (z: boolean) => {
    if (z === zoomed.current) return;
    zoomed.current = z;
    onZoomChange?.(z);
  };

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => setZoomed((e.nativeEvent.zoomScale ?? 1) > 1.01);

  const zoomAt = (x: number, y: number) => {
    const responder = scroll.current;
    if (!responder || !ZOOM) return;
    if (zoomed.current) {
      responder.scrollResponderZoomTo({ x: 0, y: 0, width, height, animated: true });
      return;
    }
    const w = width / DOUBLE_TAP_ZOOM;
    const h = height / DOUBLE_TAP_ZOOM;
    responder.scrollResponderZoomTo({ x: Math.max(0, x - w / 2), y: Math.max(0, y - h / 2), width: w, height: h, animated: true });
  };

  const onPress = (e: GestureResponderEvent) => {
    const now = Date.now();
    const tap = lastTap.current;
    if (ZOOM && tap.timer && now - tap.at < DOUBLE_TAP_MS) {
      clearTimeout(tap.timer);
      tap.timer = null;
      zoomAt(e.nativeEvent.locationX, e.nativeEvent.locationY);
      return;
    }
    tap.at = now;
    if (!ZOOM) {
      onTap();
      return;
    }
    tap.timer = setTimeout(() => {
      tap.timer = null;
      onTap();
    }, DOUBLE_TAP_MS);
  };

  return (
    <View style={{ width, height, overflow: 'hidden' }} testID={`media-page-${item.id}`}>
      <ScrollView
        ref={scroll}
        style={StyleSheet.absoluteFill}
        contentContainerStyle={{ width, height }}
        maximumZoomScale={ZOOM ? MAX_ZOOM : 1}
        minimumZoomScale={1}
        bouncesZoom
        centerContent
        // Unzoomed, a vertical drag must reach the viewer's swipe-down-to-close (no rubber-band scroll here).
        alwaysBounceVertical={false}
        alwaysBounceHorizontal={false}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={ZOOM ? onScroll : undefined}
        scrollEnabled={ZOOM}
        testID={`media-zoom-${item.id}`}
      >
        <Pressable
          onPress={onPress}
          style={{ width, height }}
          accessible
          accessibilityRole="image"
          accessibilityLabel={`Photo, ${item.name}`}
          accessibilityHint={ZOOM ? 'Double-tap and hold, or pinch, to zoom' : undefined}
        >
          <Image
            key={attempt}
            source={{ uri: original.uri, headers: original.headers }}
            placeholder={{ uri: thumb.uri, headers: thumb.headers }}
            placeholderContentFit="contain"
            style={StyleSheet.absoluteFill}
            contentFit="contain"
            transition={160}
            cachePolicy="memory-disk"
            recyclingKey={item.id}
            accessible={false}
            accessibilityIgnoresInvertColors
            onLoad={() => {
              setLoaded(true);
              setFailed(false);
            }}
            onError={() => setFailed(true)}
            testID={`media-original-${item.id}`}
          />
        </Pressable>
      </ScrollView>
      {!loaded && !failed ? <DarkLoading testID={`media-photo-loading-${item.id}`} /> : null}
      {failed ? (
        <DarkMessage
          icon="exclamationmark.triangle"
          title="Couldn’t load this photo"
          message="Check that your PC is on, then try again."
          actionLabel="Try again"
          onAction={() => {
            setFailed(false);
            setLoaded(false);
            setAttempt((a) => a + 1);
          }}
          testID={`media-photo-error-${item.id}`}
        />
      ) : null}
    </View>
  );
}

export const PhotoPage = memo(PhotoPageImpl);
