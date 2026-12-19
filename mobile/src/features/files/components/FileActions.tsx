/**
 * The file screen's one primary action: cobalt "Open" (downloads first if needed — the caption says how much),
 * replaced by a download progress card with Cancel while the file comes over.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatBytes, PillButton } from '@/core/ui';
import { colors, layout, radius, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import type { FileOpenState } from '../download/useFileOpen';
import { percent } from '../upload/labels';

export interface FileActionsProps {
  name: string;
  size: number | null;
  pcName: string | null;
  state: FileOpenState;
}

function DownloadCard({ name, size, state }: FileActionsProps) {
  const d = state.downloading!;
  const pct = percent(d.fraction);
  const amount = size ? `${formatBytes(d.bytes)} of ${formatBytes(size)}` : d.bytes ? formatBytes(d.bytes) : 'Starting…';
  return (
    <View
      style={styles.card}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Downloading ${name}`}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(d.fraction * 100) }}
      testID="download-progress"
    >
      <View style={styles.row}>
        <Text style={styles.title}>{d.action === 'share' ? 'Preparing to share…' : 'Downloading…'}</Text>
        <Text style={styles.pct}>{pct}</Text>
      </View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${Math.round(Math.min(d.fraction, 1) * 1000) / 10}%` }]} />
      </View>
      <View style={styles.row}>
        <Text style={styles.amount}>{amount}</Text>
      </View>
    </View>
  );
}

export function FileActions(props: FileActionsProps) {
  const { size, pcName, state } = props;
  if (state.downloading) {
    return (
      <View style={styles.wrap}>
        <DownloadCard {...props} />
        <Pressable onPress={state.cancel} accessibilityRole="button" accessibilityLabel="Cancel download" hitSlop={10} style={styles.cancel} testID="download-cancel">
          {({ pressed }) => <Text style={[styles.cancelText, pressed && styles.pressed]}>Cancel</Text>}
        </Pressable>
      </View>
    );
  }
  const caption = state.cached ? 'On this iPhone' : size ? `Downloads ${formatBytes(size)} from ${pcName ?? 'the PC'}` : `Downloads from ${pcName ?? 'the PC'}`;
  return (
    <View style={styles.wrap}>
      <PillButton title="Open" onPress={state.open} accessibilityHint={state.cached ? 'Opens the file' : 'Downloads the file to this iPhone and opens it'} testID="file-open" />
      <Text style={styles.caption} testID="file-open-caption">
        {caption}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: layout.side, paddingBottom: 12 },
  caption: { ...type.caption, color: colors.text3, textAlign: 'center', marginTop: 8 },
  card: { backgroundColor: colors.surface, borderRadius: radius.card, paddingHorizontal: 18, paddingVertical: 14, gap: 9 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { ...type.secondary, fontWeight: '600', color: colors.text },
  pct: { ...type.caption, fontWeight: '500', color: colors.text2, fontVariant: ['tabular-nums'] },
  amount: { ...type.caption, color: colors.text3, fontVariant: ['tabular-nums'] },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.fill, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2, backgroundColor: colors.accent },
  cancel: { alignSelf: 'center', marginTop: 10, paddingHorizontal: 12, paddingVertical: 4 },
  cancelText: { fontSize: 17, color: TEXT_COLORS.accent },
  pressed: { opacity: 0.5 },
});
