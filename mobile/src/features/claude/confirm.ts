/** A native confirm dialog as a promise (Alert on iOS; window.confirm on web, where Alert buttons don't work). */
import { Alert, Platform } from 'react-native';

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel: string;
  /** Default "Cancel". */
  cancelLabel?: string;
  destructive?: boolean;
}

export function confirmAsync({ title, message, confirmLabel, cancelLabel = 'Cancel', destructive = false }: ConfirmOptions): Promise<boolean> {
  if (Platform.OS === 'web') {
    const w = globalThis as { confirm?: (text: string) => boolean };
    return Promise.resolve(w.confirm ? w.confirm([title, message].filter(Boolean).join('\n\n')) : true);
  }
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
        { text: confirmLabel, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
