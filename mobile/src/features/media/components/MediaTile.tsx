/** One square gallery tile: thumbnail (auth headers), frosted duration badge for videos, glass day label on a day's first tile. */
import { Image } from 'expo-image';
import { memo } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { CHROME_MAX_SCALE, Icon } from '@/core/ui';
import type { MediaSource } from '@/shared/api';
import { colors } from '@/shared/tokens';
import { durationLabel, tileLabel } from '../grid';
import type { MediaItem } from '../types';

/** Web: real backdrop blur for the frosted badges (react-native-web passes it through as CSS). */
const frost: ViewStyle = Platform.OS === 'web' ? ({ backdropFilter: 'blur(12px) saturate(160%)', WebkitBackdropFilter: 'blur(12px) saturate(160%)' } as ViewStyle) : {};

export interface MediaTileProps {
  item: MediaItem;
  source: MediaSource;
  size: number;
  /** "Yesterday" — shown as a glass label in the top-left corner. */
  label?: string | null;
  /** Day name for VoiceOver ("Today. Photo, …"), also when no visible label is drawn. Defaults to `label`. */
  spokenDay?: string | null;
  onPress: (item: MediaItem) => void;
}

function MediaTileImpl({ item, source, size, label, spokenDay, onPress }: MediaTileProps) {
  const duration = durationLabel(item);
  const day = spokenDay ?? label;
  return (
    <Pressable
      onPress={() => onPress(item)}
      accessibilityRole="button"
      accessibilityLabel={day ? `${day}. ${tileLabel(item)}` : tileLabel(item)}
      accessibilityHint="Opens it full screen"
      testID={`media-tile-${item.id}`}
      style={({ pressed }) => [styles.tile, { width: size, height: size, opacity: pressed ? 0.82 : 1 }]}
    >
      <Image
        source={{ uri: source.uri, headers: source.headers }}
        recyclingKey={item.id}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        transition={120}
        cachePolicy="memory-disk"
        accessible={false}
        accessibilityIgnoresInvertColors
        testID={`media-thumb-${item.id}`}
      />
      {label ? (
        <View style={[styles.dateLabel, frost]} testID="media-date-label">
          <Text style={styles.dateText} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
            {label}
          </Text>
        </View>
      ) : null}
      {item.type === 'video' ? (
        <View style={[styles.badge, frost]} testID={`media-duration-${item.id}`}>
          <Icon name="play.fill" size={9} color="#FFFFFF" />
          {duration ? (
            <Text style={styles.badgeText} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              {duration}
            </Text>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
}

export const MediaTile = memo(MediaTileImpl);

/** Keeps white labels legible where the frosted badge sits over a light part of the photo. */
const LABEL_SHADOW = { textShadowColor: 'rgba(0,0,0,0.35)', textShadowRadius: 2, textShadowOffset: { width: 0, height: 0.5 } } as const;

const styles = StyleSheet.create({
  tile: { backgroundColor: colors.fill, overflow: 'hidden' },
  badge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    height: 20,
    paddingHorizontal: 7,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    // Dark enough that the white label stays readable over bright thumbnails (with the text shadow below).
    backgroundColor: 'rgba(20,20,24,0.5)',
  },
  badgeText: { fontSize: 12, fontWeight: '600', color: '#FFFFFF', fontVariant: ['tabular-nums'], letterSpacing: -0.1, ...LABEL_SHADOW },
  dateLabel: {
    position: 'absolute',
    left: 8,
    top: 8,
    height: 24,
    maxWidth: '86%',
    paddingHorizontal: 10,
    borderRadius: 12,
    justifyContent: 'center',
    backgroundColor: 'rgba(28,30,36,0.5)',
    borderWidth: 0.5,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  dateText: { fontSize: 13, fontWeight: '600', color: '#FFFFFF', letterSpacing: -0.1, ...LABEL_SHADOW },
});
