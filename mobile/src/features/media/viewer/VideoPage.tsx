/**
 * One video, full screen (design: Video player): blurred ambient backdrop, the picture edge to edge, floating
 * dark-glass transport at the bottom. Only the page on screen plays; its neighbours show the poster.
 * Flow: GET /play?info=true (direct file or HLS playlist) → expo-video with auth headers → our glass controls.
 */
import { Image } from 'expo-image';
import { memo, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import { errorMessage, Icon, useScreenReader } from '@/core/ui';
import { ApiError, type ApiClient } from '@/shared/api';
import type { MediaItem, PlaybackDescriptor } from '../types';
import { usePlayDescriptor } from './hooks';
import { posterSource, preparingLabel, streamSource } from './logic';
import { AmbientBackdrop, DarkLoading, DarkMessage, useFade } from './parts';
import { useExpoEngine, useSimulatedEngine, type Engine } from './playback';
import { TransportPanel } from './TransportPanel';

/** Controls fade away after this long while playing (never while paused, scrubbing or with VoiceOver on). */
export const AUTO_HIDE_MS = 3500;

export interface VideoPageProps {
  api: ApiClient;
  item: MediaItem;
  width: number;
  height: number;
  /** This page is on screen: load and play it. */
  active: boolean;
  pcName: string | null;
  chromeVisible: boolean;
  setChromeVisible: (visible: boolean) => void;
  onTap: () => void;
  /** Space under the controls (home indicator). */
  bottomInset: number;
  /** Mock mode: no real video — the poster and a clock stand in. */
  simulated: boolean;
  /** The PC's description arrived (codec for the title capsule). */
  onDescriptor?: (play: PlaybackDescriptor) => void;
  /** The transport pill was laid out: its top edge, in pt from the top of the page (keeps swipe-to-close off it). */
  onControlsLayout?: (top: number) => void;
}

function VideoPageImpl(props: VideoPageProps) {
  const { api, item, width, height, active, onTap, simulated } = props;
  const poster = posterSource(api, item, simulated);
  return (
    <View style={[styles.page, { width, height }]} testID={`media-page-${item.id}`}>
      <AmbientBackdrop source={poster} />
      <Pressable style={StyleSheet.absoluteFill} onPress={onTap} accessible={false} testID={`media-video-tap-${item.id}`}>
        <Image
          source={{ uri: poster.uri, headers: poster.headers }}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          cachePolicy="memory-disk"
          recyclingKey={item.id}
          accessible={false}
          testID={`media-poster-${item.id}`}
        />
      </Pressable>
      {active ? (
        <ActiveVideo {...props} />
      ) : (
        <View style={styles.center} pointerEvents="none">
          <View style={styles.playDisc}>
            <Icon name="play.fill" size={26} color="#FFFFFF" />
          </View>
        </View>
      )}
    </View>
  );
}

export const VideoPage = memo(VideoPageImpl);

/** The page on screen: ask the PC how to stream it, then play. */
function ActiveVideo(props: VideoPageProps) {
  const { item, pcName, onDescriptor } = props;
  const play = usePlayDescriptor(item, true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (play.data) onDescriptor?.(play.data);
  }, [play.data, onDescriptor]);

  if (play.isPending) return <DarkLoading label={preparingLabel(null, pcName)} testID="media-video-preparing" />;
  if (play.isError && !play.data) {
    return (
      <DarkMessage
        icon={play.error instanceof ApiError && play.error.status === 0 ? 'wifi.slash' : 'exclamationmark.triangle'}
        title="Can’t play this video"
        message={playErrorText(play.error, pcName)}
        actionLabel="Try again"
        busy={play.isRefetching}
        onAction={() => void play.refetch()}
        testID="media-video-error"
      />
    );
  }
  const retry = () => {
    // The file may have changed on the PC (409 video_changed): ask again, then rebuild the player.
    void play.refetch();
    setAttempt((a) => a + 1);
  };
  return props.simulated ? <SimulatedStage key={`${attempt}`} {...props} play={play.data} onRetry={retry} /> : <ExpoStage key={`${attempt}`} {...props} play={play.data} onRetry={retry} />;
}

function playErrorText(error: unknown, pcName: string | null): string {
  if (error instanceof ApiError) {
    if (error.code === 'video_unreadable') return 'The file couldn’t be read. It may be damaged or still being written.';
    if (error.code === 'ffprobe_unavailable' || error.code === 'ffmpeg_unavailable') return `${pcName ?? 'Your PC'} can’t convert this video right now (ffmpeg is missing).`;
    if (error.status === 404) return `It’s no longer on ${pcName ?? 'your PC'}.`;
  }
  return errorMessage(error, pcName);
}

interface StageProps extends VideoPageProps {
  play: PlaybackDescriptor;
  onRetry: () => void;
}

function ExpoStage(props: StageProps) {
  const { api, play, item } = props;
  const source = useMemo(() => streamSource(api, play), [api, play]);
  const engine = useExpoEngine(source, play.durationSec ?? item.durationSec ?? 0);
  return <Stage {...props} engine={engine} />;
}

function SimulatedStage(props: StageProps) {
  const engine = useSimulatedEngine(props.play.durationSec ?? props.item.durationSec ?? 0);
  return <Stage {...props} engine={engine} />;
}

/** Picture + loading / error overlays + the auto-hiding transport. */
function Stage({ engine, play, pcName, chromeVisible, setChromeVisible, onTap, bottomInset, onRetry, onControlsLayout }: StageProps & { engine: Engine }) {
  const { playback, surface } = engine;
  const fade = useFade(chromeVisible);
  const [scrubbing, setScrubbing] = useState(false);
  const [poke, setPoke] = useState(0);
  const screenReader = useScreenReader();
  // Always the latest setter, without restarting the timers below when the parent passes a new one.
  const setChrome = useEffectEvent((visible: boolean) => setChromeVisible(visible));

  useEffect(() => {
    if (!chromeVisible || !playback.playing || scrubbing || screenReader) return;
    const timer = setTimeout(() => setChrome(false), AUTO_HIDE_MS);
    return () => clearTimeout(timer);
  }, [chromeVisible, playback.playing, scrubbing, screenReader, poke]);

  // Paused or ended (or a problem) → bring the controls back.
  useEffect(() => {
    if (!playback.playing || playback.status === 'error') setChrome(true);
  }, [playback.playing, playback.status]);

  const loading = playback.status === 'loading' || (playback.status === 'ready' && !playback.firstFrame && playback.playing);

  return (
    <>
      {surface ? (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: playback.firstFrame ? 1 : 0 }]} pointerEvents="none">
          {surface}
        </Animated.View>
      ) : null}
      {surface ? <Pressable style={StyleSheet.absoluteFill} onPress={onTap} accessible={false} testID="media-video-surface-tap" /> : null}
      {loading && playback.status !== 'error' ? <DarkLoading label={play.mode === 'hls' ? preparingLabel(play, pcName) : undefined} testID="media-video-loading" /> : null}
      {playback.status === 'error' ? (
        <DarkMessage icon="exclamationmark.triangle" title="Can’t play this video" message={playback.error ?? undefined} actionLabel="Try again" onAction={onRetry} testID="media-video-error" />
      ) : null}
      <Animated.View
        style={[styles.transport, { bottom: bottomInset + 16, opacity: fade }]}
        pointerEvents={chromeVisible ? 'box-none' : 'none'}
        accessibilityElementsHidden={!chromeVisible}
        importantForAccessibility={chromeVisible ? 'auto' : 'no-hide-descendants'}
        onLayout={onControlsLayout ? (e) => onControlsLayout(e.nativeEvent.layout.y) : undefined}
        testID="media-transport-wrap"
      >
        <TransportPanel playback={playback} onInteract={() => setPoke((n) => n + 1)} onScrubbing={setScrubbing} />
      </Animated.View>
    </>
  );
}


const styles = StyleSheet.create({
  // The ambient backdrop is scaled up: keep it inside this page (not over the neighbours).
  page: { overflow: 'hidden' },
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  playDisc: { width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(20,20,24,0.45)', alignItems: 'center', justifyContent: 'center', paddingLeft: 4 },
  transport: { position: 'absolute', left: 24, right: 24 },
});
