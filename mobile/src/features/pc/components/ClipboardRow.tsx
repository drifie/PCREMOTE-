/**
 * Shared clipboard — one white row: clipboard glyph + the PC clipboard in mono, and two small buttons:
 * copy it to the iPhone · send the iPhone clipboard to the PC. Tap the text to expand long clipboards.
 */
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { errorMessage, Icon, type IconName } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { colors, layout, type } from '@/shared/tokens';
import { usePcClipboard } from '../hooks/usePcClipboard';
import { SectionLabel } from './SectionLabel';

/** Characters laid out in the row (1 line collapsed, 8 expanded — far less than this). */
const PREVIEW_CHARS = 2000;
/** Characters VoiceOver reads from the row label. */
const SPOKEN_CHARS = 200;

export function ClipboardRow({ active }: { active: boolean }) {
  const { pcName } = useConnection();
  const pc = pcName || 'PC';
  const { query, copyToPhone, sendToPc } = usePcClipboard(active);
  const [expanded, setExpanded] = useState(false);
  const text = query.data?.text ?? '';
  // Clipboards can be up to 1 MB: lay out and announce a bounded preview, never the whole thing (every 15 s poll).
  const preview = text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
  const spoken = text.length > SPOKEN_CHARS ? `${text.slice(0, SPOKEN_CHARS)}…` : text;

  let content;
  if (query.data) {
    content = text ? (
      <Text style={styles.mono} numberOfLines={expanded ? 8 : 1} testID="clipboard-text">
        {preview}
        {query.data.truncated && expanded && preview === text ? '…' : ''}
      </Text>
    ) : (
      <Text style={styles.muted} testID="clipboard-empty">
        Clipboard is empty
      </Text>
    );
  } else if (query.error) {
    content = (
      <Text style={styles.muted} numberOfLines={2} testID="clipboard-error">
        {errorMessage(query.error, pcName)} Tap to retry.
      </Text>
    );
  } else {
    content = <View style={styles.ghost} testID="clipboard-loading" />;
  }

  const onRowPress = () => {
    if (!query.data && query.error) void query.refetch();
    else if (text) setExpanded((e) => !e);
  };

  return (
    <View style={styles.section}>
      <SectionLabel title="Clipboard" />
      <View style={styles.row} testID="clipboard-row">
        <Pressable
          onPress={onRowPress}
          style={styles.body}
          accessibilityRole={text || query.error ? 'button' : undefined}
          accessibilityLabel={query.data ? (text ? `${pc} clipboard: ${spoken}` : `${pc} clipboard is empty`) : query.error ? `Couldn’t read the ${pc} clipboard` : 'Loading clipboard'}
          accessibilityHint={query.error && !query.data ? 'Tries again' : text ? (expanded ? 'Collapses' : 'Shows more') : undefined}
        >
          <Icon name="clipboard" size={19} color={colors.text} style={styles.leading} />
          <View style={styles.flex}>{content}</View>
        </Pressable>
        <SquareButton
          icon="doc.on.doc"
          label="Copy to iPhone"
          busy={copyToPhone.isPending}
          // PC-side copies send no event, so the cached text may be stale-empty: the copy re-reads it fresh and
          // says so if it really is empty. Only wait for the first load.
          disabled={!query.data && !query.error}
          onPress={() => copyToPhone.mutate()}
          testID="clipboard-copy"
        />
        <SquareButton icon="display" label={`Send iPhone clipboard to ${pc}`} busy={sendToPc.isPending} onPress={() => sendToPc.mutate()} testID="clipboard-send" />
      </View>
    </View>
  );
}

interface SquareButtonProps {
  icon: IconName;
  label: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  testID?: string;
}

function SquareButton({ icon, label, onPress, busy = false, disabled = false, testID }: SquareButtonProps) {
  const off = disabled || busy;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, busy }}
      testID={testID}
      style={({ pressed }) => [styles.square, { opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}
    >
      {busy ? <ActivityIndicator size="small" color={colors.text2} /> : <Icon name={icon} size={17} color={colors.text} weight="medium" />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 26 },
  row: {
    marginHorizontal: layout.side,
    minHeight: 56,
    borderRadius: 14,
    backgroundColor: colors.surface,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 14,
    paddingRight: 10,
    gap: 8,
  },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 12, gap: 10 },
  leading: { alignSelf: 'center' },
  flex: { flex: 1 },
  mono: { ...type.mono, fontSize: 15, lineHeight: 20, color: colors.text },
  muted: { fontSize: 14, lineHeight: 19, color: colors.text3 },
  ghost: { height: 12, width: '60%', borderRadius: 5, backgroundColor: colors.fill },
  square: { width: 34, height: 34, borderRadius: 9, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center' },
});
