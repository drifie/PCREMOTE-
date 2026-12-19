/**
 * Inline video on the file screen: a dark 16:9 card with a glass play button. Nothing loads until you tap play —
 * then expo-video streams the file from the PC (Range requests, auth header) with the native iOS controls.
 */
import { useEvent } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Glass, Icon } from '@/core/ui';
import type { MediaSource } from '@/shared/api';
import { radius, type } from '@/shared/tokens';

export interface VideoPreviewProps {
  source: MediaSource;
  name: string;
  /** "148 MB" */
  sizeLabel: string;
  pcName: string | null;
}

function Player({ source }: { source: MediaSource }) {
  const player = useVideoPlayer({ uri: source.uri, headers: source.headers }, (p) => {
    p.play();
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  // The Files tab stays mounted under the other tabs (and under a pushed screen): leaving it pauses the video, so its
  // sound never plays on with nothing on screen to stop it. Coming back leaves it paused — play is one tap away.
  useFocusEffect(
    useCallback(
      () => () => {
        try {
          player.pause();
        } catch {
          // already released
        }
      },
      [player],
    ),
  );
  return (
    <>
      <VideoView player={player} style={StyleSheet.absoluteFill} nativeControls contentFit="contain" fullscreenOptions={{ enable: true }} testID="video-player" />
      {status === 'error' ? (
        <View style={styles.center} pointerEvents="none" accessible accessibilityRole="alert" accessibilityLabel="This video can’t play here. Open it instead." testID="video-error">
          <Icon name="exclamationmark.triangle" size={22} color="#FFFFFF" />
          <Text style={styles.errorText}>This video can’t play here.{'\n'}Open it instead.</Text>
        </View>
      ) : null}
    </>
  );
}

export function VideoPreview({ source, name, sizeLabel, pcName }: VideoPreviewProps) {
  const [playing, setPlaying] = useState(false);
  return (
    <View style={styles.card} testID="video-preview">
      {playing ? (
        <Player source={source} />
      ) : (
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => setPlaying(true)}
          accessibilityRole="button"
          accessibilityLabel={`Play ${name}`}
          accessibilityHint={`Streams the video from ${pcName ?? 'the PC'}`}
          testID="video-play"
        >
          {({ pressed }) => (
            <>
              <View style={styles.center}>
                <Glass tone="dark" radius={34} style={[styles.play, pressed && styles.pressed]}>
                  <Icon name="play.fill" size={26} color="#FFFFFF" style={styles.playGlyph} />
                </Glass>
              </View>
              <Glass tone="dark" radius={12} elevated={false} style={styles.caption}>
                <Text style={styles.captionText} numberOfLines={1}>
                  {sizeLabel} · streams from {pcName ?? 'the PC'}
                </Text>
              </Glass>
            </>
          )}
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { width: '100%', aspectRatio: 16 / 9, borderRadius: radius.card, overflow: 'hidden', backgroundColor: '#131316' },
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 8 },
  play: { width: 68, height: 68, alignItems: 'center', justifyContent: 'center' },
  playGlyph: { marginLeft: 4 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
  caption: { position: 'absolute', left: 12, bottom: 12, paddingHorizontal: 10, paddingVertical: 5 },
  captionText: { ...type.badge, color: '#FFFFFF' },
  errorText: { ...type.secondary, color: '#FFFFFF', textAlign: 'center' },
});
