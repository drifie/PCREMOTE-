/**
 * Pairing step 2 (design: v2-00-first-run.jpg, middle): "Enter pairing code", `npm run pair` chip, the green
 * "Found LAPTOP …" badge, six cells that auto-submit, one status line (expiry hint · pairing · error · lock countdown).
 */
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import { colors, layout, type } from '@/shared/tokens';
import { PillButton } from '../ui/PillButton';
import { CodeCells, type CodeCellsHandle } from './CodeCells';
import { formatCountdown, foundText, type CodeError, type HealthInfo } from './logic';
import { NumberPad } from './NumberPad';
import { CodeChip, FoundBadge, InlineError, StepHeading } from './PairParts';

export interface CodeStepProps {
  pc: HealthInfo;
  code: string;
  onChange: (code: string) => void;
  pairing: boolean;
  error: CodeError | null;
  locked: boolean;
  lockedSec: number;
  shake: number;
  /** A pairing lock burned the PC's code: ask for a new one instead of showing the expiry hint. */
  needsNewCode?: boolean;
  onRetry: () => void;
  /** Draw the number pad (web — no system keyboard there). Default: web only. */
  keypad?: boolean;
}

export function CodeStep({ pc, code, onChange, pairing, error, locked, lockedSec, shake, needsNewCode = false, onRetry, keypad = Platform.OS === 'web' }: CodeStepProps) {
  const cells = useRef<CodeCellsHandle>(null);
  const [focused, setFocused] = useState(false);
  const disabled = pairing || locked;
  // After a wrong code or when a lock ends, put the caret back for the next attempt.
  useEffect(() => {
    if (!disabled) cells.current?.focus();
  }, [disabled, shake]);

  let status;
  if (pairing) {
    status = (
      <View style={styles.pairing} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={colors.text3} />
        <Text style={styles.caption}>{`Pairing with ${pc.hostname}…`}</Text>
      </View>
    );
  } else if (error?.kind === 'locked' && locked) {
    status = <InlineError text={`${error.text} Try again in ${formatCountdown(lockedSec)}.`} testID="code-error" />;
  } else if (error) {
    status = (
      <View style={styles.errorBlock}>
        <InlineError text={error.text} testID="code-error" />
        {error.kind === 'network' || error.kind === 'other' ? <PillButton title="Try again" variant="link" onPress={onRetry} style={styles.retry} testID="retry-pair" /> : null}
      </View>
    );
  } else if (needsNewCode) {
    status = (
      <Text style={styles.caption} accessibilityLiveRegion="polite" testID="code-hint">
        Run npm run pair on your PC for a new code.
      </Text>
    );
  } else {
    status = <Text style={styles.caption}>The code expires in 5 minutes.</Text>;
  }

  return (
    <View style={styles.flex}>
      <StepHeading title="Enter pairing code">
        <Text style={styles.subtitle}>On your PC, run</Text>
        <CodeChip>npm run pair</CodeChip>
      </StepHeading>

      <View style={styles.body}>
        <FoundBadge text={foundText(pc)} />
        <View style={styles.cells}>
          <CodeCells
            ref={cells}
            code={code}
            onChange={onChange}
            active={focused || keypad}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            disabled={disabled}
            shake={shake}
          />
        </View>
        <View style={styles.status}>{status}</View>
      </View>

      {keypad ? (
        <View style={styles.padWrap}>
          <NumberPad onDigit={(d) => onChange(code + d)} onDelete={() => onChange(code.slice(0, -1))} disabled={disabled} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  subtitle: { fontSize: 16, lineHeight: 22, color: colors.text2 },
  body: { paddingHorizontal: layout.side, paddingTop: 40 },
  cells: { marginTop: 16 },
  status: { marginTop: 14, minHeight: 22 },
  caption: { ...type.caption, color: colors.text2 },
  pairing: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  errorBlock: { alignItems: 'flex-start', gap: 2 },
  retry: { alignSelf: 'flex-start', marginLeft: -4 },
  padWrap: { marginTop: 'auto' },
});
