/**
 * Claude's reply as plain prose (design: no bubble) with the Markdown it actually uses: paragraphs, headings,
 * list items, **bold**, `inline code` and fenced code blocks (mono on a fill, scrolls sideways). Selectable.
 */
import { memo, useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, radius, type } from '@/shared/tokens';
import { parseBlocks, type Inline } from './model';

function Spans({ inline }: { inline: Inline[] }) {
  return (
    <>
      {inline.map((s, i) =>
        s.kind === 'bold' ? (
          <Text key={i} style={styles.bold}>
            {s.text}
          </Text>
        ) : s.kind === 'code' ? (
          <Text key={i} style={styles.inlineCode}>
            {s.text}
          </Text>
        ) : (
          s.text
        ),
      )}
    </>
  );
}

export const RichText = memo(function RichText({ text, testID }: { text: string; testID?: string }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  return (
    <View style={styles.wrap} testID={testID}>
      {blocks.map((b, i) => {
        if (b.kind === 'code') {
          return (
            <ScrollView key={i} horizontal style={styles.codeBox} contentContainerStyle={styles.codeContent} showsHorizontalScrollIndicator={false}>
              <Text style={styles.code} selectable>
                {b.text}
              </Text>
            </ScrollView>
          );
        }
        if (b.kind === 'bullet') {
          return (
            <View key={i} style={styles.bulletRow}>
              <Text style={[styles.body, styles.marker]}>{b.marker}</Text>
              <Text style={[styles.body, styles.flex]} selectable>
                <Spans inline={b.inline} />
              </Text>
            </View>
          );
        }
        return (
          <Text key={i} style={[styles.body, b.kind === 'heading' && styles.heading]} selectable accessibilityRole={b.kind === 'heading' ? 'header' : undefined}>
            <Spans inline={b.inline} />
          </Text>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  flex: { flex: 1 },
  body: { ...type.body, fontSize: 16, lineHeight: 23, color: colors.text, letterSpacing: -0.1 },
  heading: { fontWeight: '700', fontSize: 17 },
  bold: { fontWeight: '600' },
  inlineCode: { ...type.mono, fontSize: 14, backgroundColor: colors.fill, color: colors.text },
  bulletRow: { flexDirection: 'row', gap: 8, paddingLeft: 2 },
  marker: { minWidth: 14, color: colors.text2 },
  codeBox: { backgroundColor: colors.fill, borderRadius: radius.tile + 2 },
  codeContent: { paddingHorizontal: 14, paddingVertical: 12 },
  code: { ...type.mono, fontSize: 13, lineHeight: 19, color: colors.text },
});
