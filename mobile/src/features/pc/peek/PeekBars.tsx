/**
 * Screen Peek chrome (design: Screen Peek in design/out/v2-04-pc-settings.jpg) — dark glass over the screenshot.
 * Top: back circle · "● Live · 5s ago" chip · zoom chip "1.6×".
 * Bottom: one capsule with Refresh · the "● Live · 5s" toggle pill · Save.
 * Dynamic Type: the chrome sits in fixed-size glass, so its text scales up to CHROME_MAX_SCALE only; when the bar's
 * labels still can't fit the width (big text, small phone), Refresh and Save drop their titles and keep the icons.
 */
import { ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { CircleButton, Glass, Icon, NAV_INSET, type IconName } from '@/core/ui';
import { useNow } from '../hooks/useNow';
import { POLL } from '../keys';
import { barCompact, CHROME_MAX_SCALE, peekChip, spokenZoom, zoomLabel, type ChipTone, type FrameState } from './peek-format';

/** iOS dark-appearance system colours — the light-canvas tokens are too dim on black. */
const DOT: Record<ChipTone, string> = { green: '#30D158', amber: '#FF9F0A', grey: '#8E8E93' };
const INK = '#FFFFFF';
const LIVE_SECONDS = Math.round(POLL.peekMs / 1000);
/** Side room the status chip leaves for the back circle and the zoom chip. */
const CHIP_SIDE = NAV_INSET + 64 + 8;

export interface PeekTopBarProps {
  /** Frame state for the status chip (it keeps its own 1 s clock so only the chip re-renders). */
  status: FrameState;
  /** The age is ticking (screen active and a frame shown). */
  ticking: boolean;
  zoom: number;
  zoomed: boolean;
  landscape?: boolean;
  onLandscapePress?: () => void;
  onBack: () => void;
  onZoomPress: () => void;
}

export function PeekTopBar({ status, ticking, zoom, zoomed, landscape = false, onLandscapePress, onBack, onZoomPress }: PeekTopBarProps) {
  return (
    <View style={styles.top}>
      <CircleButton icon="chevron.left" label="Back" tone="dark" onPress={onBack} testID="peek-back" />
      <View style={styles.topCenter} pointerEvents="none">
        <PeekStatusChip status={status} ticking={ticking} />
      </View>
      <View style={styles.topRight}>
        {onLandscapePress ? (
          <CircleButton
            icon={landscape ? 'arrow.down.right.and.arrow.up.left' : 'arrow.up.left.and.arrow.down.right'}
            label={landscape ? 'Portrait orientation' : 'Landscape orientation'}
            tone="dark"
            size={34}
            iconSize={17}
            onPress={onLandscapePress}
            testID="peek-landscape"
          />
        ) : null}
        <Pressable
          onPress={onZoomPress}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={spokenZoom(zoom)}
          accessibilityHint={zoomed ? 'Zooms back out to fit' : 'Zooms in'}
          testID="peek-zoom"
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
        >
          <Glass tone="dark" style={[styles.chip, styles.zoomChip]}>
            <Text style={[styles.chipText, styles.zoomText]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              {zoomLabel(zoom)}
            </Text>
          </Glass>
        </Pressable>
      </View>
    </View>
  );
}

/** "● Live · 5s ago" — owns the 1 s clock, so the screenshot and the zoom view don't re-render every second. */
export function PeekStatusChip({ status, ticking }: { status: FrameState; ticking: boolean }) {
  const now = useNow(1000, ticking);
  const { width } = useWindowDimensions();
  const chip = peekChip(status, now);
  return (
    <Glass
      tone="dark"
      style={[styles.chip, { maxWidth: Math.max(120, width - 2 * CHIP_SIDE) }]}
      testID="peek-status"
      accessible
      accessibilityRole="text"
      accessibilityLabel={chip.text}
      accessibilityLiveRegion="polite"
    >
      <View style={[styles.dot, { backgroundColor: DOT[chip.tone] }]} />
      <Text style={styles.chipText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
        {chip.text}
      </Text>
    </Glass>
  );
}

export interface PeekBottomBarProps {
  live: boolean;
  onLiveChange: (on: boolean) => void;
  refreshing: boolean;
  onRefresh: () => void;
  saving: boolean;
  onSave: () => void;
  /** Control mode: touches on the picture drive the PC (click / drag / type). */
  controlMode?: boolean;
  onControlChange?: (on: boolean) => void;
  /** Opens the keyboard sheet; the button shows only in control mode. */
  onKeyboardPress?: () => void;
}

export function PeekBottomBar({ live, onLiveChange, refreshing, onRefresh, saving, onSave, controlMode = false, onControlChange, onKeyboardPress }: PeekBottomBarProps) {
  const { width, fontScale } = useWindowDimensions();
  // In control mode the bar gains buttons, so Refresh/Save titles drop to icons.
  const compact = barCompact(width, fontScale) || controlMode;
  return (
    <Glass tone="dark" style={styles.bar} testID="peek-bar">
      {onControlChange ? (
        <Pressable
          onPress={() => onControlChange(!controlMode)}
          accessibilityRole="switch"
          accessibilityLabel="Control the PC by touch"
          accessibilityHint={controlMode ? 'Touch controls the PC cursor' : 'Touch only moves the view'}
          accessibilityState={{ checked: controlMode }}
          testID="peek-control"
          style={({ pressed }) => [styles.livePill, styles.controlPill, controlMode ? styles.liveOn : styles.liveOff, pressed && styles.pressed]}
        >
          <Icon name="hand.tap" size={16} color={controlMode ? '#111214' : INK} weight="medium" />
          {compact ? null : (
            <Text style={[styles.liveText, { color: controlMode ? '#111214' : INK }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              Control
            </Text>
          )}
        </Pressable>
      ) : null}
      <BarButton icon="arrow.clockwise" title="Refresh" compact={compact} busy={refreshing} onPress={onRefresh} label="Refresh now" testID="peek-refresh" />
      <Pressable
        onPress={() => onLiveChange(!live)}
        accessibilityRole="switch"
        accessibilityLabel={`Live, refresh every ${LIVE_SECONDS} seconds`}
        accessibilityState={{ checked: live }}
        testID="peek-live"
        style={({ pressed }) => [styles.livePill, live ? styles.liveOn : styles.liveOff, pressed && styles.pressed]}
      >
        <View style={[styles.dot, { backgroundColor: live ? DOT.green : DOT.grey }]} />
        <Text style={[styles.liveText, { color: live ? '#111214' : INK }]} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{`Live · ${LIVE_SECONDS}s`}</Text>
      </Pressable>
      <BarButton icon="square.and.arrow.down" title="Save" compact={compact} busy={saving} onPress={onSave} label="Save screenshot" hint="Takes a full-resolution screenshot and opens the share sheet" testID="peek-save" />
      {controlMode && onKeyboardPress ? (
        <BarButton icon="keyboard" title="Keys" compact busy={false} onPress={onKeyboardPress} label="Keyboard" hint="Type on the PC and send shortcut keys" testID="peek-keyboard-btn" />
      ) : null}
    </Glass>
  );
}

interface BarButtonProps {
  icon: IconName;
  title: string;
  label: string;
  hint?: string;
  /** Icon only (the title doesn't fit); VoiceOver still reads `label`. */
  compact: boolean;
  busy: boolean;
  onPress: () => void;
  testID: string;
}

function BarButton({ icon, title, label, hint, compact, busy, onPress, testID }: BarButtonProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: busy, busy }}
      testID={testID}
      style={({ pressed }) => [styles.barButton, compact && styles.barButtonCompact, pressed && styles.pressed]}
    >
      <View style={styles.barIcon}>{busy ? <ActivityIndicator size="small" color={INK} testID={`${testID}-busy`} /> : <Icon name={icon} size={19} color={INK} weight="medium" />}</View>
      {compact ? null : (
        <Text style={styles.barText} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
          {title}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: NAV_INSET },
  topCenter: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chip: { height: 34, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, gap: 7 },
  chipText: { fontSize: 15, fontWeight: '500', color: INK, letterSpacing: -0.2, fontVariant: ['tabular-nums'] },
  zoomChip: { minWidth: 54, justifyContent: 'center', paddingHorizontal: 12 },
  zoomText: { fontWeight: '600' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  bar: { height: 66, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8 },
  barButton: { height: 50, minWidth: 96, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 14 },
  barButtonCompact: { minWidth: 56, paddingHorizontal: 12 },
  barIcon: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
  barText: { fontSize: 17, fontWeight: '600', color: INK, letterSpacing: -0.3 },
  livePill: { height: 44, borderRadius: 22, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 17 },
  controlPill: { paddingHorizontal: 13 },
  liveOn: { backgroundColor: 'rgba(255,255,255,0.94)' },
  liveOff: { backgroundColor: 'rgba(255,255,255,0.12)' },
  liveText: { fontSize: 16, fontWeight: '600', letterSpacing: -0.2, fontVariant: ['tabular-nums'] },
  pressed: { opacity: 0.7 },
});
