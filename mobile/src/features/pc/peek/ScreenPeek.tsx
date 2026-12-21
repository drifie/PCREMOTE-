/**
 * Screen Peek — full-screen dark live view of the PC screen (design: Screen Peek in design/out/v2-04-pc-settings.jpg).
 * Zoomable screenshot refreshed every 5 s while on screen (pauses when not focused / in background / Live off),
 * dark-glass chips on top (back · "● Live · 5s ago" · zoom), dark-glass bar at the bottom (Refresh · Live · Save).
 * Single tap hides/shows the controls (not with VoiceOver on); double tap zooms.
 */
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon, haptic, useInsets, useScreenReader } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { usePcInput } from '../hooks/usePcInput';
import { useScreenActive } from '../hooks/useScreenActive';
import { ControlKeyboard } from './ControlKeyboard';
import { PeekBottomBar, PeekTopBar } from './PeekBars';
import { frameLabel, isZoomed, TAP_ZOOM, unavailableMessage, type PeekFailure, type PeekView } from './peek-format';
import { usePeekFrames } from './usePeekFrames';
import { usePeekLandscape } from './usePeekLandscape';
import { useSaveScreen } from './useSaveScreen';
import { recallPeekView, rememberPeekView } from './view-memory';
import { ZoomableFrame, type ZoomableFrameHandle } from './ZoomableFrame';

export interface ScreenPeekProps {
  /** Open zoomed in on a spot (route params); otherwise the last view of this session, else fit. */
  initialView?: PeekView | null;
}

export function ScreenPeek({ initialView }: ScreenPeekProps) {
  const active = useScreenActive();
  const { pcName, state } = useConnection();
  const insets = useInsets();
  const frames = usePeekFrames(active);
  const { save, saving } = useSaveScreen();
  const { landscape, toggle: toggleLandscape } = usePeekLandscape();
  const [controlMode, setControlMode] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const lastInputRefresh = useRef(0);
  const { send } = usePcInput(
    useCallback(() => {
      const now = Date.now();
      if (now - lastInputRefresh.current > 400) {
        lastInputRefresh.current = now;
        frames.refresh();
      }
    }, [frames]),
  );
  const [startView] = useState<PeekView>(() => initialView ?? recallPeekView());
  const [zoom, setZoom] = useState(() => Math.round(startView.zoom * 10) / 10);
  const [chromeShown, setChromeShown] = useState(true);
  const screenReader = useScreenReader();
  const frame = useRef<ZoomableFrameHandle>(null);
  const [fade] = useState(() => new Animated.Value(1));

  const showChrome = chromeShown || screenReader || controlMode;
  useEffect(() => {
    Animated.timing(fade, { toValue: showChrome ? 1 : 0, duration: 180, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [fade, showChrome]);

  const onViewChange = useCallback((view: PeekView) => {
    rememberPeekView(view);
    setZoom(Math.round(view.zoom * 10) / 10);
  }, []);

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/pc');
  }, []);

  const toggleZoom = useCallback(() => {
    const current = frame.current?.getView();
    frame.current?.setView(current && isZoomed(current.zoom) ? { zoom: 1, center: { x: 0.5, y: 0.5 } } : { zoom: TAP_ZOOM, center: current?.center ?? { x: 0.5, y: 0.5 } });
  }, []);

  const toggleChrome = useCallback(() => setChromeShown((s) => !s), []);

  // Control mode: touches on the picture drive the PC instead of the view.
  const onControlTap = useCallback(
    (f: { x: number; y: number }) => {
      haptic('light');
      void send({ type: 'click', x: f.x, y: f.y, button: 'left' });
    },
    [send],
  );
  const onControlDoubleTap = useCallback(
    (f: { x: number; y: number }) => {
      haptic('light');
      void send({ type: 'click', x: f.x, y: f.y, button: 'left', double: true });
    },
    [send],
  );
  const onControlLongPress = useCallback(
    (f: { x: number; y: number }) => {
      haptic('medium');
      void send({ type: 'click', x: f.x, y: f.y, button: 'right' });
    },
    [send],
  );
  const onControlDrag = useCallback(
    (from: { x: number; y: number }, to: { x: number; y: number }) => {
      haptic('light');
      void send({ type: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y });
    },
    [send],
  );

  const firstFrame = frames.loadedAt === null;
  // No clock up here: the status chip ticks on its own, so the frame/zoom view re-renders only when a frame settles.
  const label = frameLabel(frames, pcName);
  const status = useMemo(() => ({ loadedAt: frames.loadedAt, failed: frames.failed, live: frames.live }), [frames.loadedAt, frames.failed, frames.live]);
  const picture = useMemo(
    () => (
      <Image
        source={frames.source}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
        cachePolicy="none"
        transition={firstFrame ? 200 : 0}
        onLoad={frames.onLoad}
        onError={frames.onError}
        accessible={false}
        testID="peek-image"
      />
    ),
    [frames.source, frames.onLoad, frames.onError, firstFrame],
  );

  return (
    // VoiceOver's escape (two-finger Z) closes it, like the back chip.
    <View style={styles.root} onAccessibilityEscape={close} testID="screen-peek">
      <StatusBar style="light" hidden={!showChrome} animated />
      <ZoomableFrame
        ref={frame}
        imageSize={frames.imageSize}
        initialView={startView}
        onViewChange={onViewChange}
        onSingleTap={toggleChrome}
        controlMode={controlMode}
        onControlTap={onControlTap}
        onControlDoubleTap={onControlDoubleTap}
        onControlLongPress={onControlLongPress}
        onControlDrag={onControlDrag}
        accessibilityLabel={label}
      >
        {picture}
      </ZoomableFrame>

      {firstFrame ? (
        <View style={styles.center} pointerEvents="box-none">
          {frames.failed ? (
            <Unavailable pcName={pcName} failure={frames.failure ?? 'unknown'} offline={state === 'offline'} live={frames.live} retrying={frames.refreshing} onRetry={frames.refresh} />
          ) : (
            <ActivityIndicator size="large" color="#FFFFFF" testID="peek-loading" accessibilityLabel={`Loading the ${pcName || 'PC'} screen`} />
          )}
        </View>
      ) : null}

      <Animated.View
        style={[styles.topWrap, { paddingTop: insets.top + 4, paddingLeft: insets.left, paddingRight: insets.right, opacity: fade }]}
        pointerEvents={showChrome ? 'box-none' : 'none'}
        accessibilityElementsHidden={!showChrome}
        importantForAccessibility={showChrome ? 'auto' : 'no-hide-descendants'}
        testID="peek-chrome-top"
      >
        <PeekTopBar status={status} ticking={active && !firstFrame} zoom={zoom} zoomed={isZoomed(zoom)} landscape={landscape} onLandscapePress={toggleLandscape} onBack={close} onZoomPress={toggleZoom} />
      </Animated.View>

      <Animated.View
        style={[styles.bottomWrap, { paddingBottom: Math.max(insets.bottom, 12) + 4, paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right, opacity: fade }]}
        pointerEvents={showChrome ? 'box-none' : 'none'}
        accessibilityElementsHidden={!showChrome}
        importantForAccessibility={showChrome ? 'auto' : 'no-hide-descendants'}
        testID="peek-chrome-bottom"
      >
        <PeekBottomBar live={frames.live} onLiveChange={frames.setLive} refreshing={frames.refreshing} onRefresh={frames.refresh} saving={saving} onSave={() => void save()} controlMode={controlMode} onControlChange={setControlMode} onKeyboardPress={() => setKeyboardOpen(true)} />
      </Animated.View>

      <ControlKeyboard
        visible={keyboardOpen}
        onClose={() => setKeyboardOpen(false)}
        onSendText={(text) => void send({ type: 'type', text })}
        onSendKey={(key) => void send({ type: 'key', key })}
        onSendKeys={(keys) => void send({ type: 'keys', keys })}
      />
    </View>
  );
}

interface UnavailableProps {
  pcName: string | null;
  failure: PeekFailure;
  offline: boolean;
  live: boolean;
  retrying: boolean;
  onRetry: () => void;
}

function Unavailable({ pcName, failure, offline, live, retrying, onRetry }: UnavailableProps) {
  return (
    <View style={styles.unavailable} testID="peek-unavailable">
      <Icon name={offline ? 'wifi.slash' : 'display'} size={34} color="rgba(255,255,255,0.7)" />
      <Text style={styles.unTitle} accessibilityRole="header">
        Screen unavailable
      </Text>
      <Text style={styles.unText}>{unavailableMessage(failure, pcName, { offline, live })}</Text>
      <Pressable
        onPress={onRetry}
        disabled={retrying}
        accessibilityRole="button"
        accessibilityLabel="Try again"
        accessibilityState={{ disabled: retrying, busy: retrying }}
        testID="peek-retry"
        style={({ pressed }) => [styles.retry, pressed && { opacity: 0.7 }]}
      >
        {retrying ? <ActivityIndicator size="small" color="#111214" /> : <Text style={styles.retryText}>Try again</Text>}
      </Pressable>
    </View>
  );
}


const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  topWrap: { position: 'absolute', top: 0, left: 0, right: 0 },
  bottomWrap: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 16 },
  unavailable: { alignItems: 'center', paddingHorizontal: 40, gap: 8 },
  unTitle: { fontSize: 19, fontWeight: '600', color: '#FFFFFF', marginTop: 6 },
  unText: { fontSize: 15, lineHeight: 21, color: 'rgba(255,255,255,0.72)', textAlign: 'center' },
  retry: { marginTop: 14, height: 44, minWidth: 128, borderRadius: 22, paddingHorizontal: 22, backgroundColor: 'rgba(255,255,255,0.94)', alignItems: 'center', justifyContent: 'center' },
  retryText: { fontSize: 16, fontWeight: '600', color: '#111214' },
});
