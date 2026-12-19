/**
 * The player's scrubber (design: thin white track, white fill, round knob). Drag or tap anywhere on it to seek;
 * while dragging the time labels follow the finger and the video seeks on release. VoiceOver: adjustable ±10 s.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { PanResponder, StyleSheet, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { clock, progressOf, timeAtX } from './logic';

export interface ScrubberProps {
  current: number;
  duration: number;
  disabled?: boolean;
  /** Called while dragging (finger time) and with null when the drag ends. */
  onScrub?: (seconds: number | null) => void;
  onSeek: (seconds: number) => void;
}

const KNOB = 13;
const STEP = 10;

export function Scrubber({ current, duration, disabled = false, onScrub, onSeek }: ScrubberProps) {
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  // PanResponder is created once: read the latest props through a ref, updated after every render (before any touch
  // can reach the responder).
  const latest = useRef({ width, duration, disabled, onScrub, onSeek });
  useLayoutEffect(() => {
    latest.current = { width, duration, disabled, onScrub, onSeek };
  });

  /** Finger x on the track when the drag began; later positions are that plus the drag distance. */
  const grantX = useRef(0);
  const at = (x: number) => timeAtX(x, latest.current.width, latest.current.duration);

  // eslint-disable-next-line react-hooks/refs -- false positive: PanResponder.create only stores these handlers; they read the refs on touch events, never during render
  const [responder] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => !latest.current.disabled,
      onMoveShouldSetPanResponder: () => !latest.current.disabled,
      // Keep the drag even when the finger wanders off the thin track (and away from the page swipe).
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e: GestureResponderEvent) => {
        grantX.current = e.nativeEvent.locationX;
        const t = at(grantX.current);
        setDrag(t);
        latest.current.onScrub?.(t);
      },
      onPanResponderMove: (_e, g) => {
        const t = at(grantX.current + g.dx);
        setDrag(t);
        latest.current.onScrub?.(t);
      },
      onPanResponderRelease: (_e, g) => {
        const t = at(grantX.current + g.dx);
        setDrag(null);
        latest.current.onScrub?.(null);
        latest.current.onSeek(t);
      },
      onPanResponderTerminate: () => {
        setDrag(null);
        latest.current.onScrub?.(null);
      },
    }),
  );

  const shown = drag ?? current;
  const p = progressOf(shown, duration);
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);

  return (
    <View
      style={styles.hit}
      onLayout={onLayout}
      {...responder.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Playback position"
      accessibilityValue={{ min: 0, max: Math.round(duration), now: Math.round(shown), text: `${clock(shown)} of ${clock(duration)}` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        if (disabled) return;
        const by = e.nativeEvent.actionName === 'increment' ? STEP : -STEP;
        onSeek(Math.min(duration, Math.max(0, current + by)));
      }}
      testID="media-scrubber"
    >
      <View style={styles.track} pointerEvents="none">
        <View style={[styles.fill, { width: `${p * 100}%` }]} />
      </View>
      <View pointerEvents="none" style={[styles.knob, drag !== null && styles.knobActive, { left: Math.max(0, p * width - (drag !== null ? KNOB * 0.7 : KNOB / 2)) }]} testID="media-scrubber-knob" />
    </View>
  );
}

const styles = StyleSheet.create({
  // Tall invisible hit area around a 3pt track.
  hit: { height: 28, justifyContent: 'center' },
  track: { height: 3.5, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.26)', overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 2, backgroundColor: '#FFFFFF' },
  knob: {
    position: 'absolute',
    top: (28 - KNOB) / 2,
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  knobActive: { width: KNOB * 1.4, height: KNOB * 1.4, borderRadius: (KNOB * 1.4) / 2, top: (28 - KNOB * 1.4) / 2 },
});
