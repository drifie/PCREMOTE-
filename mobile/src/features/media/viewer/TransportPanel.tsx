/**
 * Floating dark-glass player controls (design: bottom of the Video player): scrubber, "0:12 … −0:30",
 * back 10 s · play/pause · forward 10 s.
 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Glass, haptic } from '@/core/ui';
import { clock, remainingLabel } from './logic';
import type { Playback } from './playback';
import { Scrubber } from './Scrubber';
import { TransportGlyph, type TransportKind } from './TransportGlyph';

const SKIP = 10;

export interface TransportPanelProps {
  playback: Playback;
  /** Any touch on the controls (keeps them from auto-hiding). */
  onInteract?: () => void;
  /** Dragging the scrubber (auto-hide waits). */
  onScrubbing?: (scrubbing: boolean) => void;
}

export function TransportPanel({ playback, onInteract, onScrubbing }: TransportPanelProps) {
  const [scrub, setScrub] = useState<number | null>(null);
  const shown = scrub ?? playback.currentTime;
  const disabled = playback.status === 'error' || playback.duration <= 0;

  const press = (fn: () => void) => () => {
    haptic('light');
    onInteract?.();
    fn();
  };

  return (
    <Glass tone="dark" radius={30} style={styles.panel} testID="media-transport">
      <Scrubber
        current={playback.currentTime}
        duration={playback.duration}
        disabled={disabled}
        onScrub={(t) => {
          setScrub(t);
          onScrubbing?.(t !== null);
          onInteract?.();
        }}
        onSeek={(t) => playback.seekTo(t)}
      />
      <View style={styles.times}>
        <Text style={styles.time} testID="media-time-current">
          {clock(shown)}
        </Text>
        <Text style={styles.time} testID="media-time-remaining">
          {remainingLabel(shown, playback.duration)}
        </Text>
      </View>
      <View style={styles.buttons}>
        <TransportButton kind="back" label={`Back ${SKIP} seconds`} size={25} disabled={disabled} onPress={press(() => playback.seekBy(-SKIP))} testID="media-skip-back" />
        <TransportButton
          kind={playback.playing ? 'pause' : 'play'}
          label={playback.playing ? 'Pause' : playback.ended ? 'Play again' : 'Play'}
          size={33}
          disabled={playback.status === 'error'}
          onPress={press(() => playback.toggle())}
          testID="media-play-pause"
        />
        <TransportButton kind="forward" label={`Forward ${SKIP} seconds`} size={25} disabled={disabled} onPress={press(() => playback.seekBy(SKIP))} testID="media-skip-forward" />
      </View>
    </Glass>
  );
}

function TransportButton({ kind, label, size, disabled, onPress, testID }: { kind: TransportKind; label: string; size: number; disabled?: boolean; onPress: () => void; testID: string }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      style={({ pressed }) => [styles.button, { opacity: disabled ? 0.35 : pressed ? 0.55 : 1, transform: [{ scale: pressed ? 0.9 : 1 }] }]}
    >
      <TransportGlyph kind={kind} size={size} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: { paddingHorizontal: 22, paddingTop: 8, paddingBottom: 12 },
  times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -2 },
  time: { fontSize: 12.5, fontWeight: '500', color: 'rgba(255,255,255,0.86)', fontVariant: ['tabular-nums'] },
  buttons: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 44, marginTop: 2 },
  button: { width: 48, height: 44, alignItems: 'center', justifyContent: 'center' },
});
