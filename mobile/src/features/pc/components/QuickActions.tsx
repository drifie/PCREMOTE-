/**
 * "Quick actions" — a horizontal row of pills that bleeds to the screen edges (clearly scrollable), from
 * GET /api/pc/actions. Running, confirm and results live in useActionRunner(); the result sheet shows output.
 */
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { errorMessage, PillButton } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { colors, layout } from '@/shared/tokens';
import { useActionRunner, usePcActions } from '../hooks/usePcActions';
import { ActionPill } from './ActionPill';
import { ActionResultSheet } from './ActionResultSheet';
import { PowerPasswordDialog } from './PowerPasswordDialog';
import { SectionLabel } from './SectionLabel';

export function QuickActions() {
  const { pcName } = useConnection();
  const actions = usePcActions();
  const runner = useActionRunner();

  let body;
  if (actions.data && actions.data.length > 0) {
    body = (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scroller}
        contentContainerStyle={[styles.row, styles.rowSlop]}
        decelerationRate="fast"
        accessibilityRole="list"
        testID="quick-actions"
      >
        {actions.data.map((a) => (
          <ActionPill key={a.id} action={a} busy={runner.busy.has(a.id)} live={runner.live.has(a.id)} onPress={runner.run} />
        ))}
      </ScrollView>
    );
  } else if (actions.data) {
    body = (
      <Text style={styles.note} testID="quick-actions-empty">
        No quick actions yet. Add them to quickActions in config.json on the PC.
      </Text>
    );
  } else if (actions.error) {
    body = (
      <View style={styles.errorRow} testID="quick-actions-error">
        <Text style={[styles.note, styles.flex]} numberOfLines={2}>
          {errorMessage(actions.error, pcName)}
        </Text>
        <PillButton title="Try again" variant="link" size="compact" block={false} onPress={() => void actions.refetch()} loading={actions.isFetching} />
      </View>
    );
  } else {
    body = (
      <View style={styles.row} testID="quick-actions-loading" accessible accessibilityRole="progressbar" accessibilityLabel="Loading quick actions">
        {[76, 92, 96, 104].map((w) => (
          <View key={w} style={[styles.ghost, { width: w }]} />
        ))}
      </View>
    );
  }

  return (
    <View style={styles.section}>
      <SectionLabel title="Quick actions" />
      {body}
      <ActionResultSheet result={runner.result} onClose={runner.dismissResult} />
      <PowerPasswordDialog
        action={runner.passwordFor}
        error={runner.passwordError}
        onCancel={runner.cancelPassword}
        onSubmit={runner.submitPassword}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 26 },
  row: { flexDirection: 'row', gap: 8, paddingHorizontal: layout.side },
  // 6 pt above/below inside the scroller so the pills' vertical hitSlop (32 → 44 pt) isn't clipped; the negative
  // margin keeps the visual spacing unchanged.
  scroller: { marginVertical: -6 },
  rowSlop: { paddingVertical: 6 },
  ghost: { height: 32, borderRadius: 10, backgroundColor: colors.fill },
  note: { fontSize: 14, lineHeight: 19, color: colors.text2, paddingHorizontal: layout.side },
  errorRow: { flexDirection: 'row', alignItems: 'center', paddingRight: layout.side - 8 },
  flex: { flex: 1 },
});
