/** Empty and error states (centred, calm, one action). errorMessage() turns any thrown value into plain words. */
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { ApiError } from '@/shared/api';
import { colors, type } from '@/shared/tokens';
import { Icon, type IconName } from './Icon';
import { PillButton } from './PillButton';

/** Human message for an error from useApi() (ApiError) or anything else. */
export function errorMessage(error: unknown, pcName?: string | null): string {
  const pc = pcName || 'your PC';
  if (error instanceof ApiError) {
    if (error.code === 'aborted') return 'Cancelled.';
    // The PC took the request but didn't answer in time: it is on and may still be working — don't say "can't reach".
    if (error.code === 'timeout') return `${pcName || 'Your PC'} took too long to answer. It may still be working on it.`;
    if (error.code === 'network' || error.status === 0) {
      return error.code === 'unpaired' ? 'This phone isn’t paired with a PC yet.' : `Can’t reach ${pc}. Make sure it’s on and Tailscale is connected.`;
    }
    if (error.status === 401) return 'This phone is no longer paired. Pair it again to continue.';
    if (error.status >= 500) return error.message && error.message !== 'Internal Server Error' ? error.message : `Something went wrong on ${pc}.`;
    return error.message || 'Something went wrong.';
  }
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong.';
}

/** Icon that fits the error: neutral for a cancel, link for "not paired", clock for a timeout, offline glyph for network errors, warning otherwise. */
export function errorIcon(error: unknown): IconName {
  if (error instanceof ApiError && error.code === 'aborted') return 'xmark.circle';
  if (error instanceof ApiError && error.code === 'unpaired') return 'link';
  if (error instanceof ApiError && error.code === 'timeout') return 'clock';
  return error instanceof ApiError && error.status === 0 ? 'wifi.slash' : 'exclamationmark.triangle';
}

export interface EmptyStateProps {
  icon?: IconName;
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function EmptyState({ icon = 'tray', title, message, actionLabel, onAction, style, testID }: EmptyStateProps) {
  return (
    <View style={[styles.wrap, style]} testID={testID ?? 'empty-state'} accessible={!onAction} accessibilityLabel={[title, message].filter(Boolean).join('. ')}>
      <View style={styles.iconCircle}>
        <Icon name={icon} size={26} color={colors.text2} />
      </View>
      <Text style={styles.title}>{title}</Text>
      {message ? <Text style={styles.message}>{message}</Text> : null}
      {actionLabel && onAction ? <PillButton title={actionLabel} onPress={onAction} variant="link" style={styles.action} /> : null}
    </View>
  );
}

export interface ErrorStateProps {
  error?: unknown;
  title?: string;
  message?: string;
  pcName?: string | null;
  onRetry?: () => void;
  retrying?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function ErrorState({ error, title = 'Couldn’t load', message, pcName, onRetry, retrying = false, style, testID }: ErrorStateProps) {
  const text = message ?? errorMessage(error, pcName);
  return (
    <View style={[styles.wrap, style]} testID={testID ?? 'error-state'} accessibilityLiveRegion="polite">
      <View style={styles.iconCircle}>
        <Icon name={errorIcon(error)} size={26} color={colors.text2} />
      </View>
      <Text style={styles.title} accessibilityRole="alert">
        {title}
      </Text>
      <Text style={styles.message}>{text}</Text>
      {onRetry ? (
        <PillButton title="Try again" onPress={onRetry} loading={retrying} variant="secondary" size="compact" block={false} style={styles.action} testID="retry-button" />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, paddingVertical: 48 },
  iconCircle: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  title: { fontSize: 17, fontWeight: '600', color: colors.text, textAlign: 'center' },
  message: { ...type.secondary, color: colors.text2, textAlign: 'center', marginTop: 6 },
  action: { marginTop: 16 },
});
