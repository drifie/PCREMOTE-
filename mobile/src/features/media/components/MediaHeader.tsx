/**
 * The gallery's translucent header (fixed; the grid scrolls under it): Live Tether + gear + "…" (folders),
 * Large Title "Media", the glass All / Photos / Videos pill and — when a folder filter is on — a folder chip.
 * A hairline fades in once tiles scroll beneath it.
 */
import { BlurView } from 'expo-blur';
import { Animated, Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { CircleButton, Icon, LargeTitle, SegmentedPill, SettingsButton, TopBar, useInsets, type SegmentOption } from '@/core/ui';
import { colors, layout } from '@/shared/tokens';
import type { MediaFilter } from '../types';

export const FILTER_OPTIONS: SegmentOption<MediaFilter>[] = [
  { key: 'all', label: 'All' },
  { key: 'photo', label: 'Photos' },
  { key: 'video', label: 'Videos' },
];

/** Warm canvas, translucent (web gets a real backdrop blur; iOS a system material BlurView behind it). */
const webBackdrop: ViewStyle =
  Platform.OS === 'web'
    ? ({ backgroundColor: 'rgba(246,245,241,0.84)', backdropFilter: 'blur(20px) saturate(180%)', WebkitBackdropFilter: 'blur(20px) saturate(180%)' } as ViewStyle)
    : {};

export interface MediaHeaderProps {
  filter: MediaFilter;
  onFilter: (f: MediaFilter) => void;
  /** Name of the folder the gallery is limited to (null = all folders). */
  folderName: string | null;
  onOpenFolders: () => void;
  onClearFolder: () => void;
  /** 0 → 1 as the grid scrolls under the header (hairline opacity). */
  edgeOpacity: Animated.AnimatedInterpolation<number> | number;
  onLayout?: (e: LayoutChangeEvent) => void;
}

export function MediaHeader({ filter, onFilter, folderName, onOpenFolders, onClearFolder, edgeOpacity, onLayout }: MediaHeaderProps) {
  const insets = useInsets();
  return (
    <View style={[styles.wrap, { paddingTop: insets.top }]} onLayout={onLayout} testID="media-header">
      {Platform.OS === 'web' ? (
        <View style={[StyleSheet.absoluteFill, webBackdrop]} />
      ) : (
        <>
          <BlurView tint="systemChromeMaterialLight" intensity={70} style={StyleSheet.absoluteFill} />
          <View style={[StyleSheet.absoluteFill, styles.tint]} />
        </>
      )}
      <TopBar
        right={
          <>
            <SettingsButton />
            <CircleButton icon="ellipsis" label={folderName ? `Folders, showing ${folderName}` : 'Folders'} onPress={onOpenFolders} testID="media-folders-button" />
          </>
        }
      />
      <LargeTitle title="Media" style={styles.title} />
      <View style={styles.controls}>
        <SegmentedPill options={FILTER_OPTIONS} value={filter} onChange={onFilter} testID="media-filter" />
        {folderName ? <FolderChip name={folderName} onPress={onOpenFolders} onClear={onClearFolder} /> : null}
      </View>
      <Animated.View pointerEvents="none" style={[styles.edge, { opacity: edgeOpacity }]} />
    </View>
  );
}

function FolderChip({ name, onPress, onClear }: { name: string; onPress: () => void; onClear: () => void }) {
  return (
    <View style={styles.chip}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`Folder: ${name}`}
        accessibilityHint="Choose another folder"
        testID="media-folder-chip"
        style={({ pressed }) => [styles.chipMain, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Icon name="folder" size={14} color={colors.text} />
        <Text style={styles.chipText} numberOfLines={1}>
          {name}
        </Text>
      </Pressable>
      <Pressable
        onPress={onClear}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Show all folders`}
        testID="media-folder-clear"
        style={({ pressed }) => [styles.chipClear, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Icon name="xmark" size={11} color={colors.text2} weight="semibold" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10, paddingBottom: 10 },
  tint: { backgroundColor: 'rgba(246,245,241,0.55)' },
  title: { paddingBottom: 10 },
  /** Pill, then (when filtering) the folder chip on its own line so long names fit. */
  controls: { alignItems: 'flex-start', gap: 10, paddingHorizontal: layout.side },
  edge: { position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline },
  chip: { maxWidth: '100%', height: 32, borderRadius: 16, backgroundColor: colors.fill, flexDirection: 'row', alignItems: 'center' },
  chipMain: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 4, height: 32 },
  chipText: { fontSize: 14, fontWeight: '500', color: colors.text, flexShrink: 1 },
  chipClear: { width: 28, height: 32, alignItems: 'center', justifyContent: 'center', paddingRight: 4 },
});
