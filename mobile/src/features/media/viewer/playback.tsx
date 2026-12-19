/**
 * Video playback engines behind one small interface, so the controls don't care what plays the video:
 * - useExpoEngine: expo-video (AVPlayer on iPhone) — direct file or HLS, auth headers, our own glass controls.
 * - useSimulatedEngine: mock mode (web screenshots / demos) has no real video, so the poster stands in for the
 *   picture and a clock stands in for the player.
 */
import { useEventListener } from 'expo';
import { useVideoPlayer, VideoView, type VideoSource } from 'expo-video';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import { skipTo } from './logic';

export interface Playback {
  status: 'loading' | 'ready' | 'error';
  /** Player error text (status "error"). */
  error: string | null;
  playing: boolean;
  /** Played to the end (the play button replays). */
  ended: boolean;
  currentTime: number;
  duration: number;
  /** The first frame is on screen (the poster can fade out). */
  firstFrame: boolean;
  toggle(): void;
  play(): void;
  pause(): void;
  seekTo(seconds: number): void;
  seekBy(seconds: number): void;
}

export interface Engine {
  playback: Playback;
  /** The picture (VideoView), or null when the poster is the picture (simulated). */
  surface: ReactElement | null;
}

/** expo-video player for one stream. Starts playing as soon as it can. */
export function useExpoEngine(source: VideoSource, fallbackDuration: number): Engine {
  const player = useVideoPlayer(source, (p) => {
    p.timeUpdateEventInterval = 0.25;
    p.loop = false;
    p.play();
  });
  const [status, setStatus] = useState<Playback['status']>(() => (player.status === 'readyToPlay' ? 'ready' : player.status === 'error' ? 'error' : 'loading'));
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(() => player.playing);
  const [ended, setEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [firstFrame, setFirstFrame] = useState(false);
  /**
   * The live position for relative seeks: set synchronously by seekTo (AVPlayer seeks are async, so reading
   * player.currentTime right after one can still return the old time) and by every timeUpdate. Two quick taps on
   * "Forward 10 s" before a re-render therefore move +20 s, not +10 s.
   */
  const timeRef = useRef(0);

  useEventListener(player, 'statusChange', ({ status: s, error: e }) => {
    if (s === 'readyToPlay') {
      setStatus('ready');
      setError(null);
      if (Number.isFinite(player.duration) && player.duration > 0) setDuration(player.duration);
    } else if (s === 'error') {
      setStatus('error');
      setError(e?.message ?? 'The video couldn’t be played.');
    } else if (s === 'loading') {
      setStatus('loading');
    }
  });
  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    setPlaying(isPlaying);
    if (isPlaying) setEnded(false);
  });
  useEventListener(player, 'timeUpdate', ({ currentTime: t }) => {
    timeRef.current = t;
    setCurrentTime(t);
  });
  useEventListener(player, 'sourceLoad', ({ duration: d }) => {
    if (Number.isFinite(d) && d > 0) setDuration(d);
  });
  useEventListener(player, 'playToEnd', () => {
    setEnded(true);
    setPlaying(false);
  });

  const total = duration > 0 ? duration : fallbackDuration;
  // expo-video seeks by assigning currentTime on the imperative native player object (not React state). The compiler
  // flags that one assignment twice (on the line and on the callback holding it), so the rule is off for this callback.
  /* eslint-disable react-hooks/immutability -- false positive: the player is a native object, like a ref's target */
  const seekTo = useCallback(
    (t: number) => {
      const next = skipTo(t, 0, total);
      player.currentTime = next;
      timeRef.current = next;
      setCurrentTime(next);
      setEnded(false);
    },
    [player, total],
  );
  /* eslint-enable react-hooks/immutability */

  const playback = useMemo<Playback>(
    () => ({
      status,
      error,
      playing,
      ended,
      currentTime,
      duration: total,
      firstFrame,
      play: () => {
        if (ended) {
          player.replay();
          timeRef.current = 0;
        }
        player.play();
      },
      pause: () => player.pause(),
      toggle: () => {
        if (playing) player.pause();
        else {
          if (ended) {
            player.replay();
            timeRef.current = 0;
          }
          player.play();
        }
      },
      seekTo,
      seekBy: (s: number) => seekTo(timeRef.current + s),
    }),
    [status, error, playing, ended, currentTime, total, firstFrame, player, seekTo],
  );

  const surface = (
    <VideoView
      player={player}
      nativeControls={false}
      contentFit="contain"
      allowsPictureInPicture
      style={StyleSheet.absoluteFill}
      onFirstFrameRender={() => setFirstFrame(true)}
      testID="media-video-view"
    />
  );
  return { playback, surface };
}

/** Where the simulated clock starts: a little way in, like the design ("0:12 · −0:30" on a 0:42 clip). */
export function simulatedStart(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(12, Math.floor(duration / 3));
}

/** Mock-mode stand-in for a player: a clock that plays, pauses, seeks and ends. */
export function useSimulatedEngine(duration: number): Engine {
  const total = Number.isFinite(duration) && duration > 0 ? duration : 30;
  const [currentTime, setCurrentTime] = useState(() => simulatedStart(total));
  const [playing, setPlaying] = useState(true);
  const [ended, setEnded] = useState(false);
  /** The clock's position for the interval and the relative seeks, kept in step with each committed render. */
  const timeRef = useRef(currentTime);
  useLayoutEffect(() => {
    timeRef.current = currentTime;
  }, [currentTime]);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const next = Math.min(total, timeRef.current + 0.25);
      setCurrentTime(next);
      if (next >= total) {
        setPlaying(false);
        setEnded(true);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [playing, total]);

  const playback = useMemo<Playback>(() => {
    const play = () => {
      if (ended || timeRef.current >= total) setCurrentTime(0);
      setEnded(false);
      setPlaying(true);
    };
    const seekTo = (t: number) => {
      setCurrentTime(skipTo(t, 0, total));
      setEnded(false);
    };
    return {
      status: 'ready',
      error: null,
      playing,
      ended,
      currentTime,
      duration: total,
      firstFrame: true,
      play,
      pause: () => setPlaying(false),
      toggle: () => (playing ? setPlaying(false) : play()),
      seekTo,
      seekBy: (s: number) => seekTo(timeRef.current + s),
    };
  }, [playing, ended, currentTime, total]);

  return { playback, surface: null };
}
