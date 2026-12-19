/**
 * Toasts — a glass capsule that drops in under the Dynamic Island, above sheets too (iOS FullWindowOverlay).
 * Call from anywhere: toast.success('Copied to phone') · toast.error('Couldn’t run', 'Exit code 1') · toast.show({...}).
 * <ToastHost/> is mounted once by Core's root layout (tests can render it next to a screen to assert toasts).
 * Never over the Face ID lock or the privacy cover: live events keep arriving while locked, and a toast's text
 * (Claude's error, an action's result) is exactly what the lock hides. While locked nothing is shown or read out;
 * a toast still within its time appears once unlocked. VoiceOver hears a toast when it is actually on screen.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';
import { useLock } from '../lock/LockProvider';
import { useInsets } from './insets';
import { colors, type } from '@/shared/tokens';
import { Glass } from './Glass';
import { haptic } from './haptics';
import { Icon, type IconName } from './Icon';

export type ToastTone = 'success' | 'error' | 'info';

export interface ToastInput {
  title: string;
  message?: string;
  tone?: ToastTone;
  icon?: IconName;
  /** Default 2.6 s (errors 4 s). */
  durationMs?: number;
}

export interface ToastItem extends Required<Pick<ToastInput, 'title' | 'tone'>> {
  id: number;
  message?: string;
  icon?: IconName;
  durationMs: number;
}

let current: ToastItem | null = null;
let seq = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of [...listeners]) l();
}

function dismiss(id?: number) {
  if (!current || (id !== undefined && current.id !== id)) return;
  current = null;
  if (timer) clearTimeout(timer);
  timer = null;
  emit();
}

function show(input: ToastInput | string): number {
  const t = typeof input === 'string' ? { title: input } : input;
  const tone = t.tone ?? 'info';
  const item: ToastItem = { id: ++seq, title: t.title, message: t.message, tone, icon: t.icon, durationMs: t.durationMs ?? (tone === 'error' ? 4000 : 2600) };
  current = item;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => dismiss(item.id), item.durationMs);
  if (tone === 'success') haptic('success');
  else if (tone === 'error') haptic('error');
  emit();
  return item.id;
}

export const toast = {
  show,
  success: (title: string, message?: string) => show({ title, message, tone: 'success' }),
  error: (title: string, message?: string) => show({ title, message, tone: 'error' }),
  info: (title: string, message?: string) => show({ title, message, tone: 'info' }),
  dismiss: () => dismiss(),
};

export function useToast() {
  return toast;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The toast currently shown (null when none). */
export function useCurrentToast(): ToastItem | null {
  return useSyncExternalStore(subscribe, () => current, () => current);
}

const TONE_ICON: Record<ToastTone, { icon: IconName; color: string }> = {
  success: { icon: 'checkmark.circle.fill', color: colors.green },
  error: { icon: 'exclamationmark.circle', color: colors.red },
  info: { icon: 'info.circle', color: colors.text2 },
};

export function ToastHost({ overlay = Platform.OS === 'ios' }: { overlay?: boolean }) {
  const current = useCurrentToast();
  const lock = useLock();
  const insets = useInsets();
  const [anim] = useState(() => new Animated.Value(0));
  const announced = useRef<number | null>(null);
  // Hidden under the lock screen / privacy cover (and before the lock has decided on a cold start).
  const hidden = lock.status !== 'unlocked' || lock.covered;
  const item = hidden ? null : current;

  useEffect(() => {
    if (!item) return;
    anim.setValue(0);
    Animated.spring(anim, { toValue: 1, useNativeDriver: true, damping: 18, stiffness: 220, mass: 0.9 }).start();
    if (announced.current !== item.id) {
      announced.current = item.id;
      AccessibilityInfo.announceForAccessibility?.([item.title, item.message].filter(Boolean).join('. '));
    }
  }, [item, anim]);

  if (!item) return null;
  const look = TONE_ICON[item.tone];
  const content: ReactNode = (
    <View pointerEvents="box-none" style={[styles.host, { top: insets.top + 6 }]}>
      <Animated.View
        style={{ opacity: anim, transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-24, 0] }) }, { scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] }}
      >
        <Pressable onPress={() => dismiss(item.id)} accessibilityRole="alert" accessibilityLabel={[item.title, item.message].filter(Boolean).join('. ')} testID="toast">
          <Glass radius={24} style={styles.toast}>
            <Icon name={item.icon ?? look.icon} size={20} color={look.color} weight="semibold" />
            <View style={styles.texts}>
              <Text style={styles.title} numberOfLines={1}>
                {item.title}
              </Text>
              {item.message ? (
                <Text style={styles.message} numberOfLines={2}>
                  {item.message}
                </Text>
              ) : null}
            </View>
          </Glass>
        </Pressable>
      </Animated.View>
    </View>
  );
  return overlay ? <FullWindowOverlay>{content}</FullWindowOverlay> : content;
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 1000 },
  toast: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 18, paddingVertical: 11, minHeight: 48, maxWidth: 360 },
  texts: { flexShrink: 1 },
  title: { fontSize: 15, fontWeight: '600', color: colors.text },
  message: { ...type.caption, color: colors.text2 },
});
