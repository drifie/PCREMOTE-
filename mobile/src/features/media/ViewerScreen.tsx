/**
 * Media · Viewer & video player — design: Video player in design/out/v2-03-files-media.jpg.
 * Full screen on black (fullScreenModal): swipe left/right through the gallery's list, photos zoom, videos play with
 * floating dark-glass controls; tap toggles the chrome, swipe down closes. Route: /media/<id>?type=&folder=
 * (the gallery passes its filter so the swipe order matches what the user saw).
 */
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { Animated, FlatList, StyleSheet, View, useWindowDimensions, type ListRenderItemInfo, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { CircleButton, errorMessage, haptic, toast, useInsets, useScreenReader } from '@/core/ui';
import { isMockMode } from '@/core/api/config';
import { ApiError, useApi } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { useMediaItems } from './hooks';
import { dayLabel } from './grid';
import type { MediaItem, PlaybackDescriptor } from './types';
import { isSaveCancelled, useSaveMedia, useViewerItem } from './viewer/hooks';
import { captionFor, dismissHitSlop, shouldDismiss, shouldPrefetch, viewerFilter, viewerPages } from './viewer/logic';
import { DarkLoading, DarkMessage, useFade } from './viewer/parts';
import { PhotoPage } from './viewer/PhotoPage';
import { PhotoInfo } from './viewer/PhotoInfo';
import { VideoPage } from './viewer/VideoPage';
import { ViewerTopBar } from './viewer/ViewerTopBar';

/** How far (pt) a drag has to go down before swipe-to-close takes it, and sideways before the pager does. */
const DISMISS_SLOP = 12;

function close() {
  if (router.canGoBack()) router.back();
  else router.replace('/media');
}

export function ViewerScreen() {
  const params = useLocalSearchParams<{ id: string; type?: string; folder?: string }>();
  const id = String(params.id ?? '');
  const api = useApi();
  const insets = useInsets();
  const { pcName, state } = useConnection();
  const { width, height } = useWindowDimensions();
  const simulated = isMockMode();

  const item = useViewerItem(id);
  const list = useMediaItems(viewerFilter(params.type), params.folder ? String(params.folder) : null);
  const save = useSaveMedia();

  // The list the pager shows is fixed once both are known: single item first (instant), then the gallery list.
  const listReady = !list.isPending;
  const { pages, fromList } = useMemo(() => viewerPages(listReady ? list.items : undefined, item.data), [listReady, list.items, item.data]);
  const mode = pages.length > 1 || listReady ? 'list' : 'single';

  // The item on screen is tracked by id, so a list refresh (new items at the top, one deleted) never swaps it.
  const [currentId, setCurrentId] = useState(id);
  const [chromeShown, setChrome] = useState(true);
  // VoiceOver on → the chrome never hides on a tap (a hidden Close can't be found by swiping).
  const screenReader = useScreenReader();
  const chrome = chromeShown || screenReader;
  const [zoomed, setZoomed] = useState(false);
  const [descriptors, setDescriptors] = useState<Record<string, PlaybackDescriptor>>({});
  /** Top edge of the video transport pill (measured), so swipe-to-close stays off the controls. */
  const [controlsTop, setControlsTop] = useState<number | null>(null);
  const pager = useRef<FlatList<MediaItem>>(null);
  /** The page the pager is scrolled to (read by the effects and the scroll handler). */
  const offsetIndex = useRef(0);
  const found = pages.findIndex((p) => p.id === currentId);
  /** The same page for rendering: follows every page the pager lands on and every page the current item is found at. */
  const [shownIndex, setShownIndex] = useState(0);
  if (found >= 0 && found !== shownIndex) setShownIndex(found);
  const index = found >= 0 ? found : Math.max(0, Math.min(shownIndex, pages.length - 1));
  const current: MediaItem | undefined = pages[index] ?? item.data;

  useEffect(() => {
    if (!pages.length) return;
    if (found < 0) {
      // The item left the list (deleted on the PC): stay on the page that took its place.
      const next = pages[Math.max(0, Math.min(offsetIndex.current, pages.length - 1))];
      if (next && next.id !== currentId) setCurrentId(next.id);
      return;
    }
    if (found !== offsetIndex.current) {
      offsetIndex.current = found;
      pager.current?.scrollToOffset({ offset: found * width, animated: false });
    }
  }, [found, pages, width, currentId]);

  // Near the end of what's loaded → fetch the next gallery page (appends; the index stays put). When the opened item
  // isn't in the loaded list, only look a couple of pages further for it (see shouldPrefetch).
  const lookups = useRef(0);
  useEffect(() => {
    if (mode !== 'list' || !shouldPrefetch(fromList, pages.length - index, lookups.current)) return;
    if (list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError) {
      if (!fromList) lookups.current += 1;
      void list.fetchNextPage();
    }
  }, [mode, fromList, index, pages.length, list]);

  const toggleChrome = useCallback(() => setChrome((v) => !v), []);
  const onDescriptor = useCallback((d: PlaybackDescriptor) => setDescriptors((m) => (m[d.id] === d ? m : { ...m, [d.id]: d })), []);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (width <= 0) return;
    const next = Math.max(0, Math.min(pages.length - 1, Math.round(e.nativeEvent.contentOffset.x / width)));
    if (next !== offsetIndex.current && pages[next]) {
      offsetIndex.current = next;
      setShownIndex(next);
      setCurrentId(pages[next].id);
      setZoomed(false);
    }
  };

  // Save to iPhone: tap downloads (progress in the capsule), tap again cancels. Closing the viewer cancels too, so a
  // share sheet never pops up later over the gallery.
  const saveAbort = useRef<AbortController | null>(null);
  const [saveProgress, setSaveProgress] = useState<number | null>(null);
  useEffect(() => () => saveAbort.current?.abort(), []);
  const onSave = () => {
    if (save.isPending) {
      haptic('light');
      saveAbort.current?.abort();
      return;
    }
    if (!current) return;
    haptic('light');
    const ctrl = new AbortController();
    saveAbort.current = ctrl;
    setSaveProgress(null);
    let shown = -1;
    save.mutate(
      {
        item: current,
        signal: ctrl.signal,
        onProgress: (f) => {
          // Re-render only when the whole percent changes (progress events come many times a second).
          const pct = f === null ? -1 : Math.floor(f * 100);
          if (pct === shown || ctrl.signal.aborted) return;
          shown = pct;
          setSaveProgress(f === null ? null : pct / 100);
        },
      },
      {
        onSuccess: (how) => {
          if (how === 'opened') toast.info('Opened the original', current.name);
        },
        onError: (err) => {
          if (!isSaveCancelled(err)) toast.error('Couldn’t save to iPhone', errorMessage(err, pcName));
        },
        onSettled: () => {
          if (saveAbort.current === ctrl) saveAbort.current = null;
          setSaveProgress(null);
        },
      },
    );
  };

  // Swipe down to close (not while zoomed into a photo). A native gesture-handler pan, not a JS PanResponder: on
  // iPhone the pager's and the photo's UIScrollView recognizers would cancel the JS touch stream before a responder
  // ever saw the drag. It starts only on a clearly downward drag (12 pt), fails on a sideways one (that's the pager's
  // page swipe) or an upward one, and runs alongside the pager's own native gesture. While a video's controls are
  // showing, the band under the top of the transport pill is cut out of the pan (negative bottom hit slop): a press on
  // the scrubber or a transport button that drifts down stays with the control instead of dragging the viewer away.
  // (Gesture-handler cancels the JS touch stream when it activates, so the scrubber's PanResponder can't refuse it.)
  const [drag] = useState(() => new Animated.Value(0));
  const pagerGesture = useMemo(() => Gesture.Native(), []);
  const slopBottom = dismissHitSlop({ video: current?.type === 'video', chrome, screenHeight: height, bottomInset: insets.bottom, controlsTop })?.bottom;
  const dismissGesture = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .enabled(!zoomed)
        .activeOffsetY(DISMISS_SLOP)
        .failOffsetY(-DISMISS_SLOP)
        .failOffsetX([-DISMISS_SLOP, DISMISS_SLOP])
        // null, not undefined, to clear it: an undefined hit slop is left out of the native config update and the
        // previous cut-out would stay.
        .hitSlop(slopBottom === undefined ? null : { bottom: slopBottom })
        .simultaneousWithExternalGesture(pagerGesture)
        .withTestId('media-dismiss-pan')
        .onUpdate((e) => drag.setValue(Math.max(0, e.translationY)))
        .onEnd((e, success) => {
          // Gesture-handler velocity is points per second; shouldDismiss takes points per ms.
          if (success && shouldDismiss(e.translationY, e.velocityY / 1000)) {
            Animated.timing(drag, { toValue: height, duration: 180, useNativeDriver: true }).start(() => close());
          } else {
            Animated.spring(drag, { toValue: 0, useNativeDriver: true, damping: 20, stiffness: 240 }).start();
          }
        }),
    [zoomed, slopBottom, pagerGesture, drag, height],
  );
  const backdrop = drag.interpolate({ inputRange: [0, 320], outputRange: [1, 0.25], extrapolate: 'clamp' });
  const shrink = drag.interpolate({ inputRange: [0, 600], outputRange: [1, 0.8], extrapolate: 'clamp' });
  const chromeFade = useFade(chrome);

  const renderItem = useCallback(
    ({ item: page, index: i }: ListRenderItemInfo<MediaItem>) =>
      page.type === 'video' ? (
        <VideoPage
          api={api}
          item={page}
          width={width}
          height={height}
          active={i === index}
          pcName={pcName}
          chromeVisible={chrome}
          setChromeVisible={setChrome}
          onTap={toggleChrome}
          bottomInset={insets.bottom}
          simulated={simulated}
          onDescriptor={onDescriptor}
          onControlsLayout={setControlsTop}
        />
      ) : (
        <PhotoPage api={api} item={page} width={width} height={height} onTap={toggleChrome} onZoomChange={setZoomed} />
      ),
    [api, width, height, index, pcName, chrome, toggleChrome, insets.bottom, simulated, onDescriptor],
  );

  let body: ReactNode;
  if (!item.data && item.isPending) {
    body = <DarkLoading />;
  } else if (!item.data) {
    const gone = item.error instanceof ApiError && item.error.status === 404;
    body = gone ? (
      <DarkMessage icon="photo" title="This item is gone" message={`It’s no longer in the gallery on ${pcName ?? 'your PC'}.`} actionLabel="Close" onAction={close} testID="media-viewer-gone" />
    ) : (
      <DarkMessage
        icon="exclamationmark.triangle"
        title="Couldn’t open this item"
        message={errorMessage(item.error, pcName)}
        actionLabel="Try again"
        busy={item.isRefetching}
        onAction={() => void item.refetch()}
        testID="media-viewer-error"
      />
    );
  } else {
    body = (
      <GestureDetector gesture={pagerGesture}>
        <FlatList
          key={mode}
          ref={pager}
          testID="media-pager"
          data={pages}
          keyExtractor={(p) => p.id}
          renderItem={renderItem}
          extraData={index}
          horizontal
          pagingEnabled
          scrollEnabled={!zoomed && pages.length > 1}
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={index}
          getItemLayout={(_d, i) => ({ length: width, offset: width * i, index: i })}
          onScroll={onScroll}
          scrollEventThrottle={32}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          windowSize={3}
          removeClippedSubviews={false}
          directionalLockEnabled
        />
      </GestureDetector>
    );
  }

  const caption = current ? captionFor(current, pcName, descriptors[current.id]) : '';

  return (
    // Its own gesture root: the viewer is a full-screen modal (a separate native window root on Android).
    // VoiceOver can't swipe down to close: its escape gesture (two-finger Z) closes instead.
    <GestureHandlerRootView style={styles.screen} onAccessibilityEscape={close} testID="media-viewer">
      <StatusBar style="light" hidden={!chrome} animated />
      <Animated.View style={[StyleSheet.absoluteFill, styles.black, { opacity: backdrop }]} />
      <GestureDetector gesture={dismissGesture}>
        <Animated.View style={[styles.fill, { transform: [{ translateY: drag }, { scale: shrink }] }]} testID="media-viewer-drag">
          {body}
        </Animated.View>
      </GestureDetector>
      {current ? (
        <Animated.View
          style={[styles.top, { paddingTop: insets.top, opacity: chromeFade }]}
          pointerEvents={chrome ? 'box-none' : 'none'}
          accessibilityElementsHidden={!chrome}
          importantForAccessibility={chrome ? 'auto' : 'no-hide-descendants'}
          testID="media-viewer-chrome"
        >
          <ViewerTopBar
            title={current.name}
            caption={caption}
            online={state === 'online'}
            onClose={close}
            onSave={onSave}
            saving={save.isPending}
            saveProgress={saveProgress}
            airPlay={current.type === 'video'}
          />
        </Animated.View>
      ) : (
        <View style={[styles.top, { paddingTop: insets.top }]} pointerEvents="box-none">
          <View style={styles.closeOnly}>
            <CircleButton icon="xmark" label="Close" tone="dark" onPress={close} testID="media-viewer-close" />
          </View>
        </View>
      )}
      {current && current.type === 'photo' ? (
        <Animated.View style={[styles.bottom, { bottom: insets.bottom + 16, opacity: chromeFade }]} pointerEvents="none">
          <PhotoInfo item={current} day={dayLabel(Date.parse(current.takenAt))} />
        </Animated.View>
      ) : null}
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'transparent' },
  black: { backgroundColor: '#000000' },
  fill: { flex: 1 },
  top: { position: 'absolute', top: 0, left: 0, right: 0 },
  closeOnly: { paddingHorizontal: 16, height: 52, justifyContent: 'center', alignItems: 'flex-start' },
  bottom: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
});
