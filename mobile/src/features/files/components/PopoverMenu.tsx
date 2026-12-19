/**
 * iOS-style pull-down menu: a glass panel that grows out of the button that opened it (the "…" button,
 * the folder title). Works the same on iOS, web screenshots and tests — rows are plain Pressables.
 *
 *   const { ref, rect, open, close } = useMenuAnchor();   // destructure: reading `.ref` off the object trips react-hooks/refs
 *   <View ref={ref} collapsable={false}><CircleButton onPress={open} …/></View>
 *   <PopoverMenu anchor={rect} align="right" sections={…} onClose={close} />
 */
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Animated, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Glass, haptic, Icon, useInsets, type IconName } from '@/core/ui';
import { colors, shadow, type } from '@/shared/tokens';

export interface MenuItem {
  key: string;
  title: string;
  /** Small text under the title ("Ascending"). */
  subtitle?: string;
  /** SF Symbol on the right of the row. */
  icon?: IconName;
  /** Shows a checkmark column for the whole section; true = ticked. */
  checked?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

export interface MenuSection {
  key: string;
  /** Small grey header ("Sort by"). */
  title?: string;
  items: MenuItem[];
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Measurable = { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void };

/** Ref for the element that opens the menu + its measured position while open. */
export function useMenuAnchor(fallback?: Partial<Rect>) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const open = () => {
    const base: Rect = { x: 0, y: 0, width: 0, height: 0, ...fallback };
    const node = ref.current as unknown as Measurable | null;
    if (!node?.measureInWindow) {
      setRect(base);
      return;
    }
    let done = false;
    node.measureInWindow((x, y, width, height) => {
      done = true;
      setRect(Number.isFinite(x) && Number.isFinite(y) && (width > 0 || height > 0) ? { x, y, width, height } : base);
    });
    // Test renderer / detached views never call back.
    if (!done) setTimeout(() => setRect((r) => r ?? base), 0);
  };
  return { ref, rect, open, close: () => setRect(null) };
}

export interface PopoverMenuProps {
  /** Open while set: the rect of the element that opened it (window coordinates). */
  anchor: Rect | null;
  /** Which edge of the anchor the panel lines up with. */
  align?: 'left' | 'right';
  sections: MenuSection[];
  onClose: () => void;
  accessibilityLabel?: string;
  testID?: string;
}

const WIDTH = 252;
const GAP = 8;
const EDGE = 12;

export function PopoverMenu({ anchor, align = 'right', sections, onClose, accessibilityLabel = 'Menu', testID = 'popover-menu' }: PopoverMenuProps) {
  const visible = anchor !== null;
  const { width: screenW, height: screenH } = useWindowDimensions();
  const insets = useInsets();
  const [anim] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!visible) return;
    haptic('selection');
    anim.setValue(0);
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduce) => {
        if (cancelled) return;
        if (reduce) anim.setValue(1);
        else Animated.spring(anim, { toValue: 1, useNativeDriver: true, speed: 28, bounciness: 4 }).start();
      });
    return () => {
      cancelled = true;
    };
  }, [visible, anim]);

  if (!anchor) return null;

  const width = Math.min(WIDTH, screenW - EDGE * 2);
  const left =
    align === 'right'
      ? Math.max(EDGE, Math.min(anchor.x + anchor.width - width, screenW - width - EDGE))
      : Math.max(EDGE, Math.min(anchor.x, screenW - width - EDGE));
  const top = Math.max(insets.top + EDGE, anchor.y + anchor.height + GAP);
  const maxHeight = Math.max(160, screenH - top - insets.bottom - EDGE);
  const select = (item: MenuItem) => {
    onClose();
    item.onPress();
  };

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent supportedOrientations={['portrait']}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close menu" testID={`${testID}-backdrop`} />
      <Animated.View
        style={[
          styles.panelWrap,
          {
            top,
            left,
            width,
            opacity: anim,
            transformOrigin: align === 'right' ? 'top right' : 'top left',
            transform: [{ scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }) }],
          },
        ]}
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
      >
        <Glass radius={24} elevated={false} style={styles.panel}>
          <ScrollView style={{ maxHeight }} bounces={false} showsVerticalScrollIndicator={false}>
            {sections.map((section, si) => {
              const checkColumn = section.items.some((i) => i.checked !== undefined);
              return (
                <View key={section.key}>
                  {si > 0 ? <View style={styles.groupGap} /> : null}
                  {section.title ? (
                    <Text style={styles.sectionTitle} accessibilityRole="header">
                      {section.title}
                    </Text>
                  ) : null}
                  {section.items.map((item, ii) => (
                    <Pressable
                      key={item.key}
                      onPress={() => select(item)}
                      disabled={item.disabled}
                      accessibilityRole="menuitem"
                      accessibilityLabel={[item.title, item.subtitle].filter(Boolean).join(', ')}
                      accessibilityState={{ disabled: !!item.disabled, checked: item.checked }}
                      testID={`menu-item-${item.key}`}
                      style={({ pressed }) => [styles.row, pressed && styles.pressed, item.disabled && styles.disabled]}
                    >
                      {checkColumn ? (
                        <View style={styles.check}>{item.checked ? <Icon name="checkmark" size={15} color={colors.text} weight="semibold" /> : null}</View>
                      ) : null}
                      <View style={styles.texts}>
                        <Text style={styles.title} numberOfLines={1}>
                          {item.title}
                        </Text>
                        {item.subtitle ? (
                          <Text style={styles.subtitle} numberOfLines={1}>
                            {item.subtitle}
                          </Text>
                        ) : null}
                      </View>
                      {item.icon ? <Icon name={item.icon} size={18} color={colors.text} /> : null}
                      {ii < section.items.length - 1 ? <View style={[styles.hairline, { left: checkColumn ? 44 : 16 }]} /> : null}
                    </Pressable>
                  ))}
                </View>
              );
            })}
          </ScrollView>
        </Glass>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  panelWrap: { position: 'absolute', borderRadius: 24, ...shadow.raised },
  panel: { overflow: 'hidden', paddingVertical: 4, backgroundColor: 'rgba(250,249,246,0.86)' },
  sectionTitle: { ...type.caption, color: colors.text3, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 },
  pressed: { backgroundColor: 'rgba(17,18,20,0.06)' },
  disabled: { opacity: 0.4 },
  check: { width: 18, marginLeft: -2, alignItems: 'center' },
  texts: { flex: 1, paddingVertical: 10 },
  title: { fontSize: 17, color: colors.text },
  subtitle: { ...type.caption, color: colors.text3, marginTop: 1 },
  groupGap: { height: 8, backgroundColor: 'rgba(17,18,20,0.05)', marginVertical: 4 },
  hairline: { position: 'absolute', right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline },
});
