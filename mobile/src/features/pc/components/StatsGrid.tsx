/** CPU · GPU · RAM · Disk free — a quiet 4-column strip under the screen preview (no boxes). */
import { StyleSheet, Text, View } from 'react-native';
import { errorMessage, formatAgo, PillButton } from '@/core/ui';
import { colors, layout } from '@/shared/tokens';
import { statTiles } from '../format';
import { useNow } from '../hooks/useNow';
import type { PcStatus } from '../types';

export interface StatsGridProps {
  status: PcStatus | undefined;
  loading: boolean;
  error: unknown;
  pcName?: string | null;
  onRetry?: () => void;
  retrying?: boolean;
  /** Set (phone time of the last good snapshot) while refreshes are failing → dimmed values + "Last updated 2m ago". */
  staleSince?: number | null;
}

const LABELS = ['CPU', 'GPU', 'RAM', 'Disk free'];

export function StatsGrid({ status, loading, error, pcName, onRetry, retrying = false, staleSince = null }: StatsGridProps) {
  const now = useNow(15_000, staleSince !== null);
  if (!status && error) {
    return (
      <View style={styles.errorRow} testID="stats-error" accessibilityLiveRegion="polite">
        <Text style={styles.errorText} numberOfLines={2}>
          {errorMessage(error, pcName)}
        </Text>
        {onRetry ? <PillButton title="Try again" variant="link" size="compact" block={false} onPress={onRetry} loading={retrying} testID="stats-retry" /> : null}
      </View>
    );
  }

  if (!status) {
    return (
      <View style={styles.grid} testID="stats-loading" accessible accessibilityRole="progressbar" accessibilityLabel="Loading PC status" accessibilityState={{ busy: loading }}>
        {LABELS.map((label) => (
          <View key={label} style={styles.cell}>
            <Text style={styles.label}>{label}</Text>
            <View style={styles.valueBar} />
          </View>
        ))}
      </View>
    );
  }

  const stale = staleSince !== null;
  const updated = stale ? `Last updated ${formatAgo(staleSince, Math.max(now, staleSince))}` : null;
  return (
    <View>
      <View style={styles.grid} testID="stats-grid">
        {statTiles(status).map((tile) => (
          <View
            key={tile.key}
            style={styles.cell}
            accessible
            accessibilityLabel={stale ? `${tile.accessibilityLabel}, ${updated?.toLowerCase()}` : tile.accessibilityLabel}
            testID={`stat-${tile.key}`}
          >
            <Text style={styles.label} numberOfLines={1}>
              {tile.label}
            </Text>
            <Text style={[styles.value, stale && styles.valueStale]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {tile.value}
            </Text>
          </View>
        ))}
      </View>
      {updated ? (
        <Text style={styles.staleText} numberOfLines={1} testID="stats-stale" accessibilityLiveRegion="polite">
          {updated}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', paddingHorizontal: layout.side, paddingTop: 14 },
  cell: { flex: 1, gap: 3 },
  label: { fontSize: 13, color: colors.text2 },
  value: { fontSize: 17, fontWeight: '500', letterSpacing: -0.2, color: colors.text, fontVariant: ['tabular-nums'] },
  valueStale: { color: colors.text2 },
  staleText: { fontSize: 12, color: colors.text3, paddingHorizontal: layout.side, marginTop: 6 },
  valueBar: { height: 14, width: '62%', borderRadius: 5, backgroundColor: colors.fill, marginTop: 4, marginBottom: 2 },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: layout.side, paddingRight: layout.side - 8, paddingTop: 14, minHeight: 58 },
  errorText: { flex: 1, fontSize: 14, lineHeight: 19, color: colors.text2 },
});
