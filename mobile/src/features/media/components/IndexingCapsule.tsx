/**
 * Floating glass capsule above the tab bar while the PC re-indexes its media folders
 * (same look as Files' "Uploading 3 photos · 62%"): "Indexing new files · 120 of 480" + cobalt progress fill,
 * or "Updating library…" with a spinner before the per-file progress starts.
 */
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Glass } from '@/core/ui';
import { colors, layout } from '@/shared/tokens';
import type { IndexProgress } from '../types';

export interface IndexingCapsuleProps {
  progress: IndexProgress | null;
  pcName?: string | null;
}

export function IndexingCapsule({ progress, pcName }: IndexingCapsuleProps) {
  const known = progress && progress.total > 0;
  const fraction = known ? Math.min(1, Math.max(0, progress.probed / progress.total)) : 0;
  const pct = Math.round(fraction * 100);
  const title = known ? 'Indexing new files' : `Updating library${pcName ? ` on ${pcName}` : ''}…`;
  const a11y = known ? `${title}, ${progress.probed} of ${progress.total}` : title;
  return (
    <View pointerEvents="box-none" style={styles.host}>
      <Glass radius={22} style={styles.capsule} testID="media-indexing" accessible accessibilityRole="progressbar" accessibilityLabel={a11y} accessibilityValue={known ? { min: 0, max: 100, now: pct } : undefined}>
        <View style={styles.line}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {known ? (
            <Text style={styles.value}>{`${progress.probed.toLocaleString('en-US')} of ${progress.total.toLocaleString('en-US')}`}</Text>
          ) : (
            <ActivityIndicator size="small" color={colors.text3} />
          )}
        </View>
        {known ? (
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${pct}%` }]} />
          </View>
        ) : null}
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, bottom: layout.tabBarClearance + 6, alignItems: 'center', zIndex: 20 },
  capsule: { width: 316, maxWidth: '84%', paddingHorizontal: 22, paddingTop: 13, paddingBottom: 13, gap: 9 },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { fontSize: 14, fontWeight: '600', color: colors.text, flexShrink: 1 },
  value: { fontSize: 13, fontWeight: '500', color: colors.text2, fontVariant: ['tabular-nums'] },
  track: { height: 3, borderRadius: 1.5, backgroundColor: 'rgba(17,18,20,0.08)', overflow: 'hidden' },
  fill: { height: 3, borderRadius: 1.5, backgroundColor: colors.accent },
});
