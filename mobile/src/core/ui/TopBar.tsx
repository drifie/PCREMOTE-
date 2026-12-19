/**
 * Top row of tab roots: Live Tether pill on the left (tap to reconnect while offline), circular glass buttons on the right.
 * Inside <Screen>/<ScreenList> a hairline fades in once content scrolls under it, and (when there's no tether on the
 * left, e.g. a back button) the small centred title fades in as the large title scrolls away.
 */
import { router } from 'expo-router';
import { createContext, useContext, type ReactNode } from 'react';
import { Animated, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useConnection } from '@/shared/events';
import { colors, layout, type } from '@/shared/tokens';
import { useReconnect } from '../connection/reconnect';
import { CHROME_MAX_SCALE, NAV_INSET } from './chrome';
import { CircleButton } from './CircleButton';
import { LiveTether } from './LiveTether';

/** Provided by Screen/ScreenList: the large title text + its scroll-linked opacity for the compact title. */
export const ScrollTitleContext = createContext<{ title?: string; opacity: Animated.AnimatedInterpolation<number> | Animated.Value } | null>(null);

export const TOP_BAR_HEIGHT = 52;

export interface TopBarProps {
  /** Left content; defaults to the Live Tether pill. Pass null for nothing. */
  left?: ReactNode;
  right?: ReactNode;
  /** Compact centred title (defaults to the screen's large title, shown on scroll). */
  title?: string;
  /** Always show the compact title (screens without a large title). */
  titleAlwaysVisible?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function TopBar({ left, right, title, titleAlwaysVisible = false, style, testID }: TopBarProps) {
  const scroll = useContext(ScrollTitleContext);
  const tether = left === undefined;
  // The Live Tether pill is the anchor on tab roots — a centred compact title would collide with it.
  const compact = title ?? (tether ? undefined : scroll?.title);
  const opacity = titleAlwaysVisible ? 1 : scroll?.opacity ?? 0;
  return (
    <View style={[styles.bar, style]} testID={testID}>
      {scroll ? <Animated.View pointerEvents="none" style={[styles.edge, { opacity: scroll.opacity }]} /> : null}
      {compact ? (
        <Animated.Text
          style={[styles.title, { opacity }]}
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          accessibilityElementsHidden={!titleAlwaysVisible}
          importantForAccessibility={titleAlwaysVisible ? 'auto' : 'no-hide-descendants'}
        >
          {compact}
        </Animated.Text>
      ) : null}
      {/* The tether's text lines up with the 20pt content margin; a circle button mirrors the right one at NAV_INSET. */}
      <View style={[styles.left, tether && styles.leftTether]}>{tether ? <TetherPill /> : left}</View>
      <View style={styles.right}>{right}</View>
    </View>
  );
}

/**
 * The default left item: the Live Tether pill. While "Offline" (the socket is backing off, up to 30 s between tries)
 * a tap reconnects now. Not while "Connecting…": that would cut off a handshake that is already under way.
 */
function TetherPill() {
  const { state } = useConnection();
  const reconnect = useReconnect();
  const offline = state === 'offline';
  return <LiveTether onPress={offline ? reconnect : undefined} accessibilityHint={offline ? 'Reconnect' : undefined} />;
}

/** The gear button every tab root shows top-right → Settings sheet. */
export function SettingsButton({ onPress }: { onPress?: () => void }) {
  return <CircleButton icon="gearshape" label="Settings" onPress={onPress ?? (() => router.push('/settings'))} testID="settings-button" />;
}

const styles = StyleSheet.create({
  bar: {
    height: TOP_BAR_HEIGHT,
    paddingHorizontal: NAV_INSET,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  left: { flexShrink: 1, flexDirection: 'row', alignItems: 'center' },
  leftTether: { paddingLeft: layout.side - NAV_INSET },
  right: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  /** iOS scroll-edge hairline: appears once content scrolls under the bar. */
  edge: { position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline },
  title: {
    ...type.navTitle,
    color: colors.text,
    position: 'absolute',
    left: 110,
    right: 110,
    textAlign: 'center',
  },
});
