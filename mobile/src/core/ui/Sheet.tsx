/**
 * Sheet helpers for the form-sheet stacks (settings/**, new/**). iOS draws the grabber natively
 * (sheetGrabberVisible); on web we draw it so screenshots match the design.
 *
 *   <SheetScreen header={<SheetHeader title="Settings" onClose={() => router.back()} />}>…</SheetScreen>
 *   <SheetHeader title="Notifications" onBack={() => router.back()} />
 *   <SheetHeader title="New Session" onClose={…} right={<CircleButton variant="accent" icon="arrow.up" label="Start" …/>} />
 */
import type { ReactNode, Ref } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View, type ScrollViewInstance, type StyleProp, type ViewStyle } from 'react-native';
import { useInsets } from './insets';
import { useKeyboardInset } from './useKeyboardInset';
import { colors, type } from '@/shared/tokens';
import { CHROME_MAX_SCALE, NAV_INSET } from './chrome';
import { CircleButton } from './CircleButton';

export function Grabber() {
  return <View style={styles.grabber} accessible={false} importantForAccessibility="no" />;
}

export interface SheetHeaderProps {
  title?: string;
  /** Shows a glass ✕ on the right (or on the left when `right` is also set). */
  onClose?: () => void;
  /** Shows a glass ‹ on the left. */
  onBack?: () => void;
  left?: ReactNode;
  right?: ReactNode;
  testID?: string;
}

export function SheetHeader({ title, onClose, onBack, left, right, testID }: SheetHeaderProps) {
  const close = onClose ? <CircleButton icon="xmark" label="Close" onPress={onClose} testID="sheet-close" /> : null;
  const back = onBack ? <CircleButton icon="chevron.left" label="Back" onPress={onBack} testID="sheet-back" /> : null;
  // ✕ goes right by default; it moves left when the right slot holds the screen's own action.
  const closeOnLeft = right !== undefined && right !== null && !left && !back;
  const leftNode = left ?? back ?? (closeOnLeft ? close : null);
  const rightNode = right ?? (closeOnLeft ? null : close);
  return (
    <View testID={testID}>
      {Platform.OS === 'web' ? <Grabber /> : null}
      <View style={styles.header}>
        <View style={styles.side}>{leftNode}</View>
        {title ? (
          <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE} accessibilityRole="header">
            {title}
          </Text>
        ) : (
          <View style={styles.flex} />
        )}
        <View style={[styles.side, styles.sideRight]}>{rightNode}</View>
      </View>
    </View>
  );
}

export interface SheetScreenProps {
  header?: ReactNode;
  children?: ReactNode;
  /** false = the child scrolls itself (lists). */
  scroll?: boolean;
  /**
   * Keep the content above the keyboard. Not RN's KeyboardAvoidingView: inside a form sheet it compares sheet-relative
   * and window coordinates and comes out ~50–60pt short (see useKeyboardInset) — the body is padded by the real overlap.
   */
  keyboard?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  /** The sheet's ScrollView (scroll = true), e.g. to keep a growing text field's caret in view. */
  scrollRef?: Ref<ScrollViewInstance>;
  testID?: string;
}

export function SheetScreen({ header, children, scroll = true, keyboard = false, contentStyle, scrollRef, testID }: SheetScreenProps) {
  const insets = useInsets();
  const covered = useKeyboardInset();
  const kb = keyboard ? covered : 0;
  // Above the keyboard the home indicator is hidden behind it: only the breathing room stays.
  const pad = { paddingBottom: (kb > 0 ? 0 : insets.bottom) + 24 };
  const body = scroll ? (
    <ScrollView
      ref={scrollRef}
      style={styles.flex}
      contentContainerStyle={[styles.content, pad, contentStyle]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      testID={testID ? `${testID}-scroll` : undefined}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.flex, contentStyle]}>{children}</View>
  );
  return (
    <View style={styles.sheet} testID={testID}>
      {header}
      {keyboard ? (
        <View style={[styles.flex, { paddingBottom: kb }]} testID={testID ? `${testID}-keyboard` : undefined}>
          {body}
        </View>
      ) : (
        body
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.canvas },
  flex: { flex: 1 },
  content: { paddingTop: 4 },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 2.5, backgroundColor: 'rgba(17,18,20,0.16)', marginTop: 6 },
  header: { minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingHorizontal: NAV_INSET, paddingTop: 6 },
  side: { width: 92, flexDirection: 'row', alignItems: 'center' },
  sideRight: { justifyContent: 'flex-end' },
  title: { ...type.navTitle, color: colors.text, flex: 1, textAlign: 'center' },
});
