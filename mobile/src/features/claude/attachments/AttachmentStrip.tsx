/**
 * The row of attached photos (design v2-02, under the prompt): small rounded thumbnails, a dark ✕ to remove each,
 * a cobalt progress bar while uploading, a red badge when an upload failed (tap the photo to try again — or a red "!"
 * with no retry when the PC refused the file for good), and a red status line ("Too large together", "Can’t send
 * this photo · remove it", …) with the PC's reason under it.
 */
import { Image } from 'expo-image';
import { Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Icon } from '@/core/ui';
import { colors, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import { attachmentLabel, stripProblem, stripReason, stripStatus, summarize, type Attachment } from './model';

export interface AttachmentStripProps {
  items: readonly Attachment[];
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
  /** Thumbnail edge in points. */
  size?: number;
  /** Left/right padding of the scrolling row. */
  inset?: number;
  /** Show "Uploading 2 photos…" / "1 photo didn’t upload" (+ the PC's reason) under the row. */
  showStatus?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function Thumb({ a, index, total, size, onRemove, onRetry }: { a: Attachment; index: number; total: number; size: number; onRemove: () => void; onRetry: () => void }) {
  const refused = a.state === 'failed' && !!a.permanent;
  const failed = a.state === 'failed' && !refused;
  const uploading = a.state === 'uploading';
  return (
    <View style={[styles.cell, { width: size + 6, height: size + 6 }]} testID={`attachment-${a.key}`}>
      <Pressable
        onPress={failed ? onRetry : undefined}
        disabled={!failed}
        accessibilityRole={failed ? 'button' : 'image'}
        accessibilityLabel={attachmentLabel(a, index, total)}
        accessibilityHint={failed ? 'Uploads it again' : undefined}
        testID={`attachment-thumb-${a.key}`}
        style={[styles.thumb, { width: size, height: size }]}
      >
        <Image source={{ uri: a.uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} accessibilityIgnoresInvertColors />
        {uploading ? (
          <View style={styles.veil} testID={`attachment-progress-${a.key}`}>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${Math.max(6, Math.round(a.progress * 100))}%` }]} />
            </View>
          </View>
        ) : null}
        {failed || refused ? (
          <View style={[styles.veil, styles.failedVeil]} testID={`attachment-failed-${a.key}`}>
            {refused ? (
              <View style={styles.failedBadge} testID={`attachment-refused-${a.key}`}>
                <Text style={styles.refusedMark} allowFontScaling={false}>
                  !
                </Text>
              </View>
            ) : (
              <View style={styles.failedBadge} testID={`attachment-retry-${a.key}`}>
                <Icon name="arrow.clockwise" size={14} color="#FFFFFF" weight="bold" />
              </View>
            )}
          </View>
        ) : null}
      </Pressable>
      <Pressable
        onPress={onRemove}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={`Remove photo ${index + 1}`}
        testID={`attachment-remove-${a.key}`}
        style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
      >
        <Icon name="xmark" size={9} color="#FFFFFF" weight="bold" />
      </Pressable>
    </View>
  );
}

export function AttachmentStrip({ items, onRemove, onRetry, size = 56, inset = 0, showStatus = false, style, testID = 'attachment-strip' }: AttachmentStripProps) {
  if (items.length === 0) return null;
  const summary = summarize(items);
  const status = showStatus ? stripStatus(summary) : null;
  const reason = status ? stripReason(items) : null;
  const problem = stripProblem(summary);
  return (
    <View style={style} testID={testID}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.row, { paddingHorizontal: inset }]}>
        {items.map((a, i) => (
          <Thumb key={a.key} a={a} index={i} total={items.length} size={size} onRemove={() => onRemove(a.key)} onRetry={() => onRetry(a.key)} />
        ))}
      </ScrollView>
      {status ? (
        <Text style={[styles.status, { paddingHorizontal: inset }, problem && styles.statusFailed]} accessibilityLiveRegion="polite" testID={`${testID}-status`}>
          {status}
        </Text>
      ) : null}
      {reason ? (
        <Text style={[styles.reason, { paddingHorizontal: inset }]} numberOfLines={2} testID={`${testID}-reason`}>
          {reason}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { gap: 6, alignItems: 'flex-end' },
  cell: { justifyContent: 'flex-end' },
  thumb: { borderRadius: 10, overflow: 'hidden', backgroundColor: colors.fill },
  veil: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.38)', justifyContent: 'flex-end', padding: 6 },
  track: { height: 4, borderRadius: 2, backgroundColor: 'rgba(17,18,20,0.22)', overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2, backgroundColor: colors.accent },
  failedVeil: { backgroundColor: 'rgba(17,18,20,0.35)', alignItems: 'center', justifyContent: 'center' },
  failedBadge: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.red, alignItems: 'center', justifyContent: 'center' },
  refusedMark: { color: '#FFFFFF', fontSize: 16, lineHeight: 18, fontWeight: '800' },
  remove: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(17,18,20,0.72)',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
  status: { ...type.caption, color: colors.text3, marginTop: 6 },
  statusFailed: { color: TEXT_COLORS.red },
  reason: { ...type.caption, color: colors.text3, marginTop: 2 },
});
