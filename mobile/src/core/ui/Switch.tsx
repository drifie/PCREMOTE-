/**
 * Native switch — always iOS green when on (never cobalt). Selection haptic on change.
 * On web, react-native-web's own switch is a short Material-style track with an overhanging thumb, so the web build
 * (screenshots) draws an iOS-shaped one instead: 51×31 track, 27pt white thumb inset 2pt. iOS/Android keep RNSwitch.
 */
import { Platform, Pressable, Switch as RNSwitch, StyleSheet, View } from 'react-native';
import { colors } from '@/shared/tokens';
import { haptic } from './haptics';

const OFF_TRACK = '#E2E1DC';

export interface SwitchProps {
  value: boolean;
  onValueChange?: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}

export function Switch({ value, onValueChange, disabled = false, accessibilityLabel, testID }: SwitchProps) {
  const change = (v: boolean) => {
    haptic('selection');
    onValueChange?.(v);
  };
  if (Platform.OS === 'web') {
    return (
      <Pressable
        onPress={() => change(!value)}
        disabled={disabled}
        accessibilityRole="switch"
        accessibilityState={{ checked: value, disabled }}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
        style={[styles.track, { backgroundColor: value ? colors.switchOn : OFF_TRACK, opacity: disabled ? 0.5 : 1 }]}
      >
        <View style={[styles.thumb, { transform: [{ translateX: value ? 20 : 0 }] }]} />
      </Pressable>
    );
  }
  return (
    <RNSwitch
      value={value}
      onValueChange={change}
      disabled={disabled}
      trackColor={{ true: colors.switchOn, false: OFF_TRACK }}
      ios_backgroundColor={OFF_TRACK}
      thumbColor="#FFFFFF"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create({
  track: { width: 51, height: 31, borderRadius: 15.5, padding: 2, justifyContent: 'center' },
  thumb: {
    width: 27,
    height: 27,
    borderRadius: 13.5,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000000',
    shadowOpacity: 0.15,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 2 },
  },
});
