/**
 * "Pair another phone": a one-time 6-digit code (POST /api/settings/pairing-code, valid 5 minutes) shown big,
 * with a live countdown, Copy and New code. Lives inside an inset group on the Paired phones screen.
 */
import * as Clipboard from 'expo-clipboard';
import { StyleSheet, Text, View } from 'react-native';
import { PillButton, toast } from '@/core/ui';
import { colors, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import type { PairingCode } from './api';
import { mmss, spacedCode } from './format';
import { useCountdown } from './useCountdown';

export interface PairingCodeCardProps {
  code: PairingCode;
  /** When it expires, in ms on this phone's clock (pairingDeadline) — not the PC's `expiresAt`. */
  deadline: number;
  /** The PC made a newer code since (only the latest one works). */
  replaced?: boolean;
  creating?: boolean;
  onNewCode: () => void;
}

export function PairingCodeCard({ code, deadline, replaced = false, creating = false, onNewCode }: PairingCodeCardProps) {
  const left = useCountdown(deadline);
  const dead = replaced || left === 0;
  const status = replaced ? 'Replaced by a newer code' : left === 0 ? 'Expired' : `Expires in ${mmss(left ?? 0)}`;

  const copy = () => {
    Clipboard.setStringAsync(code.code)
      .then(() => toast.success('Code copied'))
      .catch(() => toast.error('Couldn’t copy the code'));
  };

  return (
    <View style={styles.card} testID="pairing-code">
      <Text style={styles.caption}>Pairing code</Text>
      <Text
        style={[styles.code, dead && styles.dead]}
        accessibilityLabel={`Pairing code ${code.code.split('').join(' ')}`}
        selectable
        testID="pairing-code-digits"
      >
        {spacedCode(code.code)}
      </Text>
      <Text style={[styles.status, dead && styles.statusDead]} accessibilityLiveRegion="polite" testID="pairing-code-status">
        {status}
      </Text>
      <Text style={styles.help}>On the other iPhone, open PC Remote, tap “Pair with your PC” and enter this code.</Text>
      <View style={styles.buttons}>
        {!dead ? <PillButton title="Copy" icon="doc.on.doc" variant="secondary" size="compact" block={false} onPress={copy} testID="pairing-code-copy" /> : null}
        <PillButton
          title="New code"
          icon="arrow.clockwise"
          variant={dead ? 'primary' : 'secondary'}
          size="compact"
          block={false}
          loading={creating}
          onPress={onNewCode}
          testID="pairing-code-new"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignItems: 'center', paddingHorizontal: 20, paddingTop: 20, paddingBottom: 20 },
  caption: { ...type.sectionHeader, color: colors.text2, textTransform: 'uppercase', letterSpacing: 0.6 },
  code: { fontSize: 46, fontWeight: '700', letterSpacing: 6, color: colors.text, fontVariant: ['tabular-nums'], marginTop: 6 },
  dead: { color: colors.text3, textDecorationLine: 'line-through' },
  status: { ...type.secondary, color: colors.text2, marginTop: 2 },
  statusDead: { color: TEXT_COLORS.red, fontWeight: '500' },
  help: { ...type.caption, color: colors.text3, textAlign: 'center', marginTop: 12, maxWidth: 290 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
