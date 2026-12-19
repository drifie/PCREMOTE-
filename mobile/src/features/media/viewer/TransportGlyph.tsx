/**
 * Solid transport glyphs (play / pause / back / forward). iPhone uses the SF Symbols (play.fill …); elsewhere the
 * Material fallback font draws them hollow, so they are drawn with views to stay solid like the design.
 */
import { Platform, StyleSheet, View } from 'react-native';
import { Icon, type IconName } from '@/core/ui';

export type TransportKind = 'play' | 'pause' | 'back' | 'forward';

const SF: Record<TransportKind, IconName> = { play: 'play.fill', pause: 'pause.fill', back: 'backward.fill', forward: 'forward.fill' };

export function TransportGlyph({ kind, size, color = '#FFFFFF' }: { kind: TransportKind; size: number; color?: string }) {
  if (Platform.OS === 'ios') return <Icon name={SF[kind]} size={size} color={color} weight="semibold" />;
  if (kind === 'pause') {
    const bar = { width: size * 0.26, height: size * 0.82, borderRadius: size * 0.06, backgroundColor: color };
    return (
      <View style={[styles.row, { width: size, height: size, gap: size * 0.2 }]} testID="glyph-pause">
        <View style={bar} />
        <View style={bar} />
      </View>
    );
  }
  if (kind === 'play') {
    return (
      <View style={[styles.row, { width: size, height: size, paddingLeft: size * 0.12 }]} testID="glyph-play">
        <Triangle size={size * 0.8} color={color} />
      </View>
    );
  }
  // Two triangles pointing the same way, slightly overlapping (⏪ / ⏩).
  const t = size * 0.6;
  return (
    <View style={[styles.row, { width: size, height: size, transform: kind === 'back' ? [{ scaleX: -1 }] : undefined }]} testID={`glyph-${kind}`}>
      <Triangle size={t} color={color} />
      <Triangle size={t} color={color} style={{ marginLeft: -t * 0.12 }} />
    </View>
  );
}

/** Right-pointing triangle, `size` tall, built from borders. */
function Triangle({ size, color, style }: { size: number; color: string; style?: object }) {
  return (
    <View
      style={[
        {
          width: 0,
          height: 0,
          borderTopWidth: size / 2,
          borderBottomWidth: size / 2,
          borderLeftWidth: size * 0.86,
          borderTopColor: 'transparent',
          borderBottomColor: 'transparent',
          borderLeftColor: color,
        },
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' } });
