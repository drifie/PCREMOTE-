/**
 * The zoomable screenshot.
 * iOS: UIScrollView's own pinch-zoom and pan (ScrollView min/max zoom, centerContent, bouncesZoom) — exactly how
 * Photos feels, no JS gesture code. Double tap zooms to 2.5× on the spot / back to fit via zoomToRect.
 * Web (screenshot build) / Android: the same view model drawn with a transform (zoom + centre; no pinch).
 * Single tap toggles the controls.
 * Memoised: the parent re-renders on every frame/zoom step, this only when its own props change (the 2560 px picture
 * and the zoomable UIScrollView are left alone in the middle of a pinch).
 */
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { centerFromScroll, clampZoom, doubleTapView, fitSize, MAX_ZOOM, zoomRect, zoomTranslate, type PeekView, type Size } from './peek-format';
import { useTaps } from './useTaps';

export interface ZoomableFrameHandle {
  setView: (view: PeekView) => void;
  getView: () => PeekView;
}

export interface ZoomableFrameProps {
  ref?: Ref<ZoomableFrameHandle>;
  /** Pixel size of the frame (null until the first one loads). */
  imageSize: Size | null;
  /** Where to start (route params / remembered view / fit). */
  initialView: PeekView;
  /** Every zoom/pan change (scroll events are throttled). */
  onViewChange?: (view: PeekView) => void;
  onSingleTap?: () => void;
  accessibilityLabel: string;
  /** The picture — fills the fitted content box. */
  children: ReactNode;
  testID?: string;
}

export const ZoomableFrame = memo(function ZoomableFrame({ ref, imageSize, initialView, onViewChange, onSingleTap, accessibilityLabel, children, testID = 'peek-frame' }: ZoomableFrameProps) {
  /** Read at render (not module load) so tests can exercise both paths. */
  const NATIVE_ZOOM = Platform.OS === 'ios';
  const [viewport, setViewport] = useState<Size | null>(null);
  /** Web/Android: the drawn view. iOS: only the starting view — UIScrollView owns the live state. */
  const [view, setViewState] = useState<PeekView>(initialView);
  const live = useRef<PeekView>(initialView);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const appliedInitial = useRef(false);
  const notify = useRef(onViewChange);
  notify.current = onViewChange;

  const fit = useMemo(() => fitSize(imageSize, viewport ?? { w: 0, h: 0 }), [imageSize, viewport]);
  const port = viewport ?? { w: 0, h: 0 };
  const box = useMemo(() => ({ width: fit.w, height: fit.h }), [fit]);

  const update = useCallback((next: PeekView) => {
    live.current = next;
    notify.current?.(next);
  }, []);

  const setView = useCallback(
    (next: PeekView) => {
      const target = { zoom: clampZoom(next.zoom), center: next.center };
      if (NATIVE_ZOOM) {
        if (!viewport) return;
        scroll.current?.scrollResponderZoomTo({ ...zoomRect(fit, viewport, target), animated: true });
        return; // the scroll events report the new view
      }
      setViewState(target);
      update(target);
    },
    [NATIVE_ZOOM, fit, viewport, update],
  );

  useImperativeHandle(ref, () => ({ setView, getView: () => live.current }), [setView]);

  // iOS: jump to the starting view once the frame size is known (content size depends on it).
  useEffect(() => {
    if (!NATIVE_ZOOM || appliedInitial.current || !viewport || !imageSize) return;
    appliedInitial.current = true;
    if (initialView.zoom <= 1) return;
    const id = requestAnimationFrame(() => scroll.current?.scrollResponderZoomTo({ ...zoomRect(fitSize(imageSize, viewport), viewport, initialView), animated: false }));
    return () => cancelAnimationFrame(id);
  }, [NATIVE_ZOOM, viewport, imageSize, initialView]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setViewport((prev) => (prev && prev.w === width && prev.h === height ? prev : { w: width, h: height }));
  }, []);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!viewport) return;
      const { zoomScale = 1, contentOffset } = e.nativeEvent;
      update({ zoom: clampZoom(zoomScale), center: centerFromScroll(contentOffset, zoomScale, fit, viewport) });
    },
    [fit, viewport, update],
  );

  const onPress = useTaps(
    () => onSingleTap?.(),
    (at) => {
      // Tap point → fraction of the picture. iOS reports it in unzoomed content points; the transform fallback in
      // the scaled box, so divide by the zoom there.
      const scale = NATIVE_ZOOM ? 1 : clampZoom(live.current.zoom);
      const tap = { x: fit.w > 0 ? at.x / scale / fit.w : 0.5, y: fit.h > 0 ? at.y / scale / fit.h : 0.5 };
      setView(doubleTapView(live.current.zoom, tap));
    },
  );

  const picture = (
    <Pressable
      onPress={onPress}
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={box}
      testID={`${testID}-picture`}
    >
      {children}
    </Pressable>
  );

  if (NATIVE_ZOOM) {
    return (
      <View style={styles.fill} onLayout={onLayout} testID={testID}>
        {viewport ? (
          <ScrollView
            ref={scroll}
            style={styles.fill}
            contentContainerStyle={box}
            minimumZoomScale={1}
            maximumZoomScale={MAX_ZOOM}
            bouncesZoom
            centerContent
            showsHorizontalScrollIndicator={false}
            showsVerticalScrollIndicator={false}
            contentInsetAdjustmentBehavior="never"
            scrollEventThrottle={32}
            onScroll={onScroll}
            testID={`${testID}-scroll`}
          >
            {picture}
          </ScrollView>
        ) : null}
      </View>
    );
  }

  const shift = zoomTranslate(fit, port, view);
  return (
    <View style={[styles.fill, styles.clip]} onLayout={onLayout} testID={testID}>
      {viewport ? (
        <View
          style={{
            position: 'absolute',
            left: (port.w - fit.w) / 2,
            top: (port.h - fit.h) / 2,
            width: fit.w,
            height: fit.h,
            transform: [{ translateX: shift.x }, { translateY: shift.y }, { scale: clampZoom(view.zoom) }],
          }}
          testID={`${testID}-content`}
        >
          {picture}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  clip: { overflow: 'hidden' },
});
