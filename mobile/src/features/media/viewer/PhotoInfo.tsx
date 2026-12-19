/** Small dark-glass caption under a photo: "Today · 14:05" over the folder name ("Norway 2026"). */
import { StyleSheet, Text } from 'react-native';
import { Glass } from '@/core/ui';
import { baseName } from '../grid';
import type { MediaItem } from '../types';
import { timeOfDay } from './logic';

export function PhotoInfo({ item, day }: { item: MediaItem; day: string }) {
  const time = timeOfDay(item.takenAt);
  const when = [day, time].filter(Boolean).join(' · ');
  const folder = baseName(item.folder);
  return (
    <Glass tone="dark" radius={20} style={styles.capsule} accessible accessibilityLabel={`${when}, ${folder}`} testID="media-photo-info">
      <Text style={styles.when} numberOfLines={1}>
        {when}
      </Text>
      <Text style={styles.folder} numberOfLines={1}>
        {folder}
      </Text>
    </Glass>
  );
}

const styles = StyleSheet.create({
  capsule: { paddingHorizontal: 18, paddingVertical: 8, alignItems: 'center', maxWidth: 280 },
  when: { fontSize: 13, fontWeight: '600', color: '#FFFFFF', fontVariant: ['tabular-nums'] },
  folder: { fontSize: 11.5, fontWeight: '500', color: 'rgba(255,255,255,0.75)', marginTop: 1 },
});
