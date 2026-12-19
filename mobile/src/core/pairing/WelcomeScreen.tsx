/**
 * /welcome (design: v2-00-first-run.jpg, left): dimensional app icon, "Your PC, in your pocket.", three
 * Apple-style feature rows, the one cobalt action "Pair with your PC" and the Tailscale caption.
 * Scrolls only when it has to (small phones, large Dynamic Type).
 */
import { router } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, type } from '@/shared/tokens';
import { AppIcon } from '../ui/AppIcon';
import { Icon, type IconName } from '../ui/Icon';
import { useInsets } from '../ui/insets';
import { PillButton } from '../ui/PillButton';

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  { icon: 'bubble.left', title: 'Claude, anywhere', text: 'Start sessions, reply and approve from your phone.' },
  { icon: 'folder', title: 'Files & media', text: 'Browse, stream and upload over your own network.' },
  { icon: 'desktopcomputer', title: 'Your PC at a glance', text: 'Status, screen peek and quick actions.' },
];

function FeatureRow({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  return (
    <View style={styles.feature} accessible accessibilityLabel={`${title}. ${text}`}>
      <View style={styles.tile}>
        <Icon name={icon} size={21} color={colors.text} />
      </View>
      <View style={styles.featureText}>
        <Text style={styles.featureTitle}>{title}</Text>
        <Text style={styles.featureBody}>{text}</Text>
      </View>
    </View>
  );
}

export function WelcomeScreen() {
  const insets = useInsets();
  return (
    <View style={[styles.root, { paddingTop: insets.top }]} testID="welcome-screen">
      <ScrollView style={styles.flex} contentContainerStyle={styles.scroll} bounces={false} showsVerticalScrollIndicator={false}>
        <View style={styles.hero}>
          <AppIcon size={104} />
          <Text style={styles.title} accessibilityRole="header">
            {'Your PC,\nin your pocket.'}
          </Text>
        </View>
        <View style={styles.features}>
          {FEATURES.map((f) => (
            <FeatureRow key={f.title} {...f} />
          ))}
        </View>
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) + 10 }]}>
        <PillButton title="Pair with your PC" onPress={() => router.push('/pair')} accessibilityHint="Connect this iPhone to your Windows PC" testID="pair-button" />
        <Text style={styles.caption}>Needs Tailscale on your PC and iPhone</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  flex: { flex: 1 },
  scroll: { flexGrow: 1, paddingBottom: 16 },
  hero: { alignItems: 'center', paddingTop: 70 },
  title: { marginTop: 30, fontSize: 36, lineHeight: 41, fontWeight: '700', letterSpacing: -1.2, color: colors.text, textAlign: 'center' },
  features: { marginTop: 56, paddingLeft: 30, paddingRight: 36, gap: 26 },
  feature: { flexDirection: 'row', alignItems: 'flex-start', gap: 18 },
  tile: { width: 44, height: 44, borderRadius: 13, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  featureText: { flex: 1, paddingTop: 1 },
  featureTitle: { fontSize: 17, fontWeight: '600', letterSpacing: -0.3, color: colors.text },
  featureBody: { ...type.secondary, fontSize: 15, lineHeight: 20, color: colors.text2, marginTop: 2 },
  footer: { paddingHorizontal: 24, paddingTop: 12, alignItems: 'center', gap: 16 },
  caption: { ...type.caption, color: colors.text3, textAlign: 'center' },
});
