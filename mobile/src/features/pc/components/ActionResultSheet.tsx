/**
 * Result of a foreground quick action that printed something: an iOS page sheet with the exit code,
 * duration and the output (mono, selectable, copyable).
 */
import * as Clipboard from 'expo-clipboard';
import { Modal, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Grabber, PillButton, SheetHeader, StatusDot, toast, useInsets } from '@/core/ui';
import { colors, layout, radius, type } from '@/shared/tokens';
import { describeResult } from '../format';
import type { ShownResult } from '../hooks/usePcActions';

export interface ActionResultSheetProps {
  result: ShownResult | null;
  onClose: () => void;
}

export function ActionResultSheet({ result, onClose }: ActionResultSheetProps) {
  return (
    <Modal visible={!!result} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} allowSwipeDismissal>
      {result ? <ResultBody result={result} onClose={onClose} /> : null}
    </Modal>
  );
}

function ResultBody({ result, onClose }: { result: ShownResult; onClose: () => void }) {
  const insets = useInsets();
  const summary = describeResult(result);
  const stdout = result.stdout.replace(/\s+$/, '');
  const stderr = result.stderr.replace(/\s+$/, '');
  const copy = async () => {
    try {
      await Clipboard.setStringAsync([stdout, stderr].filter(Boolean).join('\n'));
      toast.success('Output copied');
    } catch {
      toast.error('Couldn’t copy the output');
    }
  };

  return (
    <View style={styles.sheet} testID="action-result">
      {/* SheetHeader draws the grabber on web; a pageSheet Modal has none on iOS. */}
      {Platform.OS !== 'web' ? <Grabber /> : null}
      <SheetHeader title={result.name} onClose={onClose} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <View style={styles.summary} accessible accessibilityLabel={summary.text}>
          <StatusDot tone={summary.tone === 'success' ? 'green' : 'red'} size={8} />
          <Text style={styles.summaryText} testID="action-result-summary">
            {summary.text}
          </Text>
        </View>
        {result.truncated ? <Text style={styles.caption}>Output was cut at 64 KB.</Text> : null}
        {stdout ? <OutputBlock title="Output" text={stdout} testID="action-result-stdout" /> : null}
        {stderr ? <OutputBlock title="Errors" text={stderr} testID="action-result-stderr" /> : null}
        <PillButton title="Copy output" icon="doc.on.doc" variant="secondary" onPress={copy} style={styles.copy} testID="action-result-copy" />
      </ScrollView>
    </View>
  );
}

function OutputBlock({ title, text, testID }: { title: string; text: string; testID: string }) {
  return (
    <View style={styles.block}>
      <Text style={styles.blockTitle}>{title}</Text>
      <ScrollView horizontal style={styles.output} contentContainerStyle={styles.outputInner} showsHorizontalScrollIndicator={false}>
        <Text style={styles.mono} selectable testID={testID}>
          {text}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.canvas },
  content: { paddingHorizontal: layout.side, paddingTop: 4 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  summaryText: { fontSize: 16, fontWeight: '500', color: colors.text },
  caption: { ...type.caption, color: colors.text3, marginTop: 6 },
  block: { marginTop: 20 },
  blockTitle: { fontSize: 13, fontWeight: '600', color: colors.text2, marginBottom: 8 },
  output: { borderRadius: radius.card, backgroundColor: colors.surface },
  outputInner: { padding: 14 },
  mono: { ...type.mono, lineHeight: 19, color: colors.text },
  copy: { marginTop: 24 },
});
