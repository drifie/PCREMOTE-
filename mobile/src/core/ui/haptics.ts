/** Haptic feedback that never throws (web / simulator / no Taptic Engine just do nothing). */
import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

export type HapticKind = 'light' | 'medium' | 'selection' | 'success' | 'warning' | 'error';

export function haptic(kind: HapticKind = 'light'): void {
  if (Platform.OS === 'web') return;
  let p: Promise<void> | undefined;
  try {
    switch (kind) {
      case 'selection':
        p = Haptics.selectionAsync();
        break;
      case 'success':
        p = Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        break;
      case 'warning':
        p = Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        break;
      case 'error':
        p = Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        break;
      case 'medium':
        p = Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        break;
      default:
        p = Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  } catch {
    return;
  }
  p?.catch(() => undefined);
}
