/** Presentational pieces of the delivery screen: the status hero and the "How to set it up" steps. */
import { StyleSheet, Text, View } from 'react-native';
import { Icon, StatusDot, type DotTone } from '@/core/ui';
import { colors, radius, type } from '@/shared/tokens';

export function DeliveryHero({ title, detail, tone }: { title: string; detail: string; tone: DotTone }) {
  return (
    <View style={styles.hero} accessible accessibilityLabel={`Bark delivery: ${title}. ${detail}`} accessibilityLiveRegion="polite" testID="delivery-status">
      <View style={styles.tile}>
        <Icon name="bell" size={28} color={colors.text} />
      </View>
      <View style={styles.statusLine}>
        <StatusDot tone={tone} size={8} />
        <Text style={styles.title}>{title}</Text>
      </View>
      <Text style={styles.detail}>{detail}</Text>
    </View>
  );
}

export const SETUP_STEPS: readonly string[] = [
  'Install Bark from the App Store on this iPhone and allow its notifications.',
  'In Bark, copy your push URL. It looks like https://api.day.app/yourkey.',
  'Paste it into Device key above. The server and key are filled in for you.',
];

export function SetupSteps() {
  return (
    <View style={styles.steps} testID="setup-steps">
      {SETUP_STEPS.map((text, i) => (
        <View key={text} style={styles.step} accessible accessibilityLabel={`Step ${i + 1}. ${text}`}>
          {i > 0 ? <View style={styles.separator} /> : null}
          <View style={styles.num}>
            <Text style={styles.numText}>{i + 1}</Text>
          </View>
          <Text style={styles.stepText}>{text}</Text>
        </View>
      ))}
    </View>
  );
}

const STEP_TEXT_LEFT = 16 + 24 + 12;

const styles = StyleSheet.create({
  hero: { alignItems: 'center', paddingTop: 6, paddingBottom: 24, paddingHorizontal: 36 },
  tile: { width: 64, height: 64, borderRadius: 18, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { ...type.title, color: colors.text },
  detail: { ...type.secondary, color: colors.text2, textAlign: 'center', marginTop: 4 },
  steps: { paddingVertical: 4 },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  separator: { position: 'absolute', top: 0, right: 0, left: STEP_TEXT_LEFT, height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline },
  num: { width: 24, height: 24, borderRadius: radius.pill, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  numText: { fontSize: 13, fontWeight: '600', color: colors.text },
  stepText: { ...type.body, fontSize: 15, lineHeight: 21, color: colors.text, flex: 1 },
});
