/**
 * Viewer top chrome (design: Video player): dark-glass close button, title capsule "city-sunset.mov" over
 * "● LAPTOP · 4K HEVC", and a dark-glass capsule with Save (download → share sheet) and, for videos on iPhone, AirPlay.
 */
import { VideoAirPlayButton } from 'expo-video';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { CircleButton, Glass, Icon } from '@/core/ui';
import { colors } from '@/shared/tokens';

export interface ViewerTopBarProps {
  title: string;
  caption: string;
  online: boolean;
  onClose: () => void;
  /** Save to iPhone; while saving the same button cancels. */
  onSave: () => void;
  saving: boolean;
  /** Download progress 0…1 while saving (null: size not known yet → spinner). */
  saveProgress?: number | null;
  /** Show the AirPlay route picker (videos on iOS). */
  airPlay: boolean;
}

export function ViewerTopBar({ title, caption, online, onClose, onSave, saving, saveProgress = null, airPlay }: ViewerTopBarProps) {
  const pct = saving && saveProgress !== null ? Math.round(saveProgress * 100) : null;
  const showAirPlay = airPlay && Platform.OS === 'ios';
  return (
    <View style={styles.bar} pointerEvents="box-none" testID="media-viewer-top">
      {/* Centred on the screen (not between the unequal side buttons), like the design. */}
      <View style={styles.middle} pointerEvents="box-none">
        <Glass tone="dark" style={styles.title} accessible accessibilityRole="header" accessibilityLabel={`${title}, ${caption}`} testID="media-viewer-title">
          <Text style={styles.name} numberOfLines={1} ellipsizeMode="middle">
            {title}
          </Text>
          {caption ? (
            <View style={styles.captionRow}>
              <View style={[styles.dot, { backgroundColor: online ? colors.switchOn : 'rgba(255,255,255,0.5)' }]} />
              <Text style={styles.caption} numberOfLines={1}>
                {caption}
              </Text>
            </View>
          ) : null}
        </Glass>
      </View>

      <CircleButton icon="xmark" label="Close" tone="dark" onPress={onClose} testID="media-viewer-close" />

      {/* One action (photos, videos without AirPlay): a 44pt circle like Close; two: the design's capsule. */}
      <Glass tone="dark" radius={showAirPlay ? undefined : 22} style={showAirPlay ? styles.actions : styles.single} testID="media-viewer-actions">
        <Pressable
          onPress={onSave}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={saving ? 'Cancel saving' : 'Save to iPhone'}
          accessibilityHint={saving ? 'Stops downloading the original' : 'Downloads the original from your PC and opens the share sheet'}
          accessibilityState={{ busy: saving }}
          accessibilityValue={pct !== null ? { min: 0, max: 100, now: pct, text: `${pct}%` } : undefined}
          testID="media-viewer-save"
          style={({ pressed }) => [showAirPlay ? styles.action : styles.singleAction, { opacity: pressed ? 0.6 : 1 }]}
        >
          {pct !== null ? (
            <Text style={styles.percent} numberOfLines={1} testID="media-viewer-save-progress">
              {pct}%
            </Text>
          ) : saving ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <Icon name="square.and.arrow.down" size={19} color="#FFFFFF" weight="medium" />
          )}
        </Pressable>
        {showAirPlay ? (
          <View style={styles.action} accessibilityLabel="AirPlay" testID="media-viewer-airplay">
            <VideoAirPlayButton tint="#FFFFFF" activeTint={colors.accent} prioritizeVideoDevices style={styles.airplay} />
          </View>
        ) : null}
      </Glass>
    </View>
  );
}

/** Room each side of the title capsule: margin + the widest side control (Save + AirPlay) + a gap. */
const SIDE = 16 + 88 + 8;

const styles = StyleSheet.create({
  bar: { height: 52, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  middle: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, paddingHorizontal: SIDE, alignItems: 'center', justifyContent: 'center' },
  title: { maxWidth: '100%', minHeight: 44, paddingHorizontal: 18, paddingVertical: 6, justifyContent: 'center', alignItems: 'center' },
  name: { fontSize: 14, fontWeight: '600', color: '#FFFFFF', letterSpacing: -0.2 },
  captionRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  caption: { fontSize: 11.5, fontWeight: '500', color: 'rgba(255,255,255,0.78)', letterSpacing: -0.1 },
  actions: { height: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
  action: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  single: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  singleAction: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  airplay: { width: 26, height: 26 },
  percent: { fontSize: 11.5, fontWeight: '600', color: '#FFFFFF', fontVariant: ['tabular-nums'], letterSpacing: -0.3 },
});
