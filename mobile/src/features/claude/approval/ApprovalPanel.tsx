/**
 * The glass approval panel that takes the composer's place while Claude waits for you (design v2-01, middle phone):
 * amber dot "Allow this command?", the command in mono, Deny (neutral) / Allow (cobalt, the one primary action),
 * and "Always allow …" as a quiet tertiary button when Claude Code offers a rule. Presentational — Approval.tsx wires it.
 * The mono box holds the WHOLE command / change (multi-line); past ~5 lines it scrolls and flashes its scroll bar.
 */
import { useRef } from 'react';
import { ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { Glass, PillButton, StatusDot } from '@/core/ui';
import { colors, layout, radius, type } from '@/shared/tokens';
import type { PendingPermission } from '../types';
import { alwaysLabel, approvalDetail, approvalTitle, type Decision } from './model';

export interface ApprovalPanelProps {
  permission: PendingPermission;
  /** Other questions waiting in this session after this one. */
  more: number;
  /** The button whose answer is on its way (others are disabled meanwhile). */
  answering: Decision | null;
  onAnswer: (decision: Decision) => void;
  /** Bottom padding (home indicator). */
  bottomInset: number;
}

export function ApprovalPanel({ permission, more, answering, onAnswer, bottomInset }: ApprovalPanelProps) {
  const title = approvalTitle(permission);
  const detail = approvalDetail(permission);
  const busy = answering !== null;
  const always = permission.canAlways ? alwaysLabel(permission) : null;
  const reason = permission.reason?.trim();
  const scroll = useRef<ScrollViewInstance>(null);

  return (
    <View style={[styles.wrap, { paddingBottom: bottomInset + 8 }]} testID="approval-panel">
      <Glass radius={radius.panel} elevated style={styles.panel}>
        <View style={styles.head}>
          <StatusDot tone="amber" size={10} />
          <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite" numberOfLines={2} testID="approval-title">
            {title}
          </Text>
          {more > 0 ? (
            <Text style={styles.more} testID="approval-more">
              {more} more
            </Text>
          ) : null}
        </View>

        <View style={styles.code} accessible accessibilityLabel={`${permission.toolName}: ${detail}`} testID="approval-detail">
          <ScrollView
            ref={scroll}
            style={styles.codeScroll}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            // More than fits: flash the scroll bar so it's clear there is more to read before answering.
            onContentSizeChange={(_w, h) => {
              if (h > CODE_MAX_HEIGHT) scroll.current?.flashScrollIndicators();
            }}
            testID="approval-detail-scroll"
          >
            <Text style={styles.codeText} selectable>
              {detail}
            </Text>
          </ScrollView>
        </View>

        {reason ? (
          <Text style={styles.reason} numberOfLines={3} testID="approval-reason">
            {reason}
          </Text>
        ) : null}

        <View style={styles.buttons}>
          <View style={styles.flex}>
            <PillButton
              title="Deny"
              variant="secondary"
              size="compact"
              onPress={() => onAnswer('deny')}
              loading={answering === 'deny'}
              disabled={busy}
              accessibilityHint="Claude won’t run it and carries on"
              testID="approval-deny"
            />
          </View>
          <View style={styles.flex}>
            <PillButton
              title="Allow"
              variant="primary"
              size="compact"
              haptic={false}
              onPress={() => onAnswer('allow')}
              loading={answering === 'allow'}
              disabled={busy}
              accessibilityHint="Lets Claude run it once"
              testID="approval-allow"
            />
          </View>
        </View>

        {always ? (
          <PillButton
            title={always}
            variant="tertiary"
            onPress={() => onAnswer('always')}
            loading={answering === 'always'}
            disabled={busy}
            accessibilityHint="Allows it now and doesn’t ask again for this"
            style={styles.always}
            testID="approval-always"
          />
        ) : (
          <View style={styles.noAlways} />
        )}
      </Glass>
    </View>
  );
}

const CODE_MAX_HEIGHT = 104;

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: layout.side - 10, paddingTop: 8 },
  panel: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 4 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 2 },
  title: { ...type.rowTitle, color: colors.text, flex: 1 },
  more: { ...type.caption, color: colors.text3, fontWeight: '500' },
  code: { marginTop: 12, backgroundColor: colors.fill, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  codeScroll: { maxHeight: CODE_MAX_HEIGHT },
  codeText: { ...type.mono, fontSize: 14, lineHeight: 20, color: colors.text },
  reason: { ...type.caption, color: colors.text2, marginTop: 8, paddingHorizontal: 2 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 14 },
  flex: { flex: 1 },
  always: { alignSelf: 'center', marginTop: 2 },
  noAlways: { height: 12 },
});
