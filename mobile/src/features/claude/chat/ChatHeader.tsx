/**
 * Chat top bar (design v2-01): glass ‹ · project name + coloured status line · glass ■ stop.
 * Stop only shows while Claude is working; otherwise an empty 44pt slot keeps the title centred. The not-found
 * screen (`actions={false}`) shows no right-hand action at all.
 */
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { CHROME_MAX_SCALE, CircleButton, Glass, NAV_INSET, statusTextColor, type DotTone } from '@/core/ui';
import { colors, layout, type } from '@/shared/tokens';
import type { SessionStatus } from '../types';
import { isBusy, statusLine } from './model';

export interface ChatHeaderProps {
  title: string;
  status: SessionStatus | undefined;
  topInset: number;
  onBack: () => void;
  onStop: () => void;
  stopping: boolean;
  /** false = no Stop slot (e.g. "Session not found"). */
  actions?: boolean;
}

/** Status words use the text-safe variants of the dot colours (the dot colours are under 4.5:1 as text). */
function toneColor(tone: DotTone): string {
  return statusTextColor(tone);
}

export function ChatHeader({ title, status, topInset, onBack, onStop, stopping, actions = true }: ChatHeaderProps) {
  const line = statusLine(status);
  const busy = isBusy(status);
  return (
    <View style={[styles.bar, { paddingTop: topInset }]} testID="chat-header">
      <View style={styles.row}>
        <CircleButton icon="chevron.left" label="Back" onPress={onBack} testID="chat-back" />
        <View style={styles.center} accessible accessibilityRole="header" accessibilityLabel={[title, line?.text].filter(Boolean).join(', ')}>
          <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE} testID="chat-title">
            {title}
          </Text>
          {line ? (
            <Text style={[styles.status, { color: toneColor(line.tone) }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE} testID="chat-status">
              {line.text}
            </Text>
          ) : null}
        </View>
        {!actions ? (
          <View style={styles.slot} />
        ) : stopping ? (
          <Glass radius={layout.circleButton / 2} style={styles.spinner}>
            <ActivityIndicator size="small" color={colors.text2} accessibilityLabel="Stopping" />
          </Glass>
        ) : busy ? (
          <CircleButton icon="stop.fill" iconSize={15} label="Stop Claude" onPress={onStop} testID="chat-stop" />
        ) : (
          <View style={styles.slot} testID="chat-stop-slot" />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { backgroundColor: colors.canvas },
  row: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: NAV_INSET, gap: 10 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { ...type.navTitle, color: colors.text, letterSpacing: -0.2 },
  status: { fontSize: 13, fontWeight: '500', marginTop: 1 },
  slot: { width: layout.circleButton, height: layout.circleButton },
  spinner: { width: layout.circleButton, height: layout.circleButton, alignItems: 'center', justifyContent: 'center' },
});
