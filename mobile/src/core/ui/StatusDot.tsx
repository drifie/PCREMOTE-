/** Status dot: green running/online · amber needs you · grey idle · red error. */
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { colors } from '@/shared/tokens';

export type DotTone = 'green' | 'amber' | 'grey' | 'red' | 'accent';

const TONE: Record<DotTone, string> = {
  green: colors.green,
  amber: colors.amber,
  grey: '#9CA1AB',
  red: colors.red,
  accent: colors.accent,
};

/** Claude session status (running / waiting_approval / idle / done / error / stopped) → dot colour. */
export function statusTone(status: string | null | undefined): DotTone {
  switch (status) {
    case 'running':
    case 'starting':
    case 'online':
      return 'green';
    case 'waiting_approval':
    case 'needs_you':
    case 'connecting':
      return 'amber';
    case 'error':
    case 'failed':
      return 'red';
    default:
      return 'grey';
  }
}

export function dotColor(tone: DotTone): string {
  return TONE[tone];
}

/**
 * Text-safe variants of the dot colours for status WORDS ("Running", "Needs you"). The dot colours are 2.9–3.0:1 on
 * the canvas — fine for a glyph, too light for text. All of these are ≥ 4.5:1 on canvas #F6F5F1 and on white.
 */
export const STATUS_TEXT: Record<DotTone, string> = {
  green: '#15803D', // 4.6:1 on canvas
  amber: '#B45309', // 4.6:1
  grey: colors.text3, // 4.56:1
  red: '#B91C1C', // 5.9:1
  accent: colors.accent,
};

export function statusTextColor(tone: DotTone): string {
  return STATUS_TEXT[tone];
}

export interface StatusDotProps {
  tone?: DotTone;
  /** Alternative to tone: a status string mapped by statusTone(). */
  status?: string | null;
  size?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function StatusDot({ tone, status, size = 8, style, testID }: StatusDotProps) {
  const t = tone ?? statusTone(status);
  return (
    <View
      testID={testID}
      accessible={false}
      importantForAccessibility="no"
      style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: TONE[t] }, style]}
    />
  );
}
