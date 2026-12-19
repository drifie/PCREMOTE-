/**
 * One paired phone inside an inset group. Not a GroupedRow: that groups its children into one accessibility
 * element, which would hide the separate "Remove" button from VoiceOver.
 */
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon, StatusDot } from '@/core/ui';
import { colors, layout, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import type { PairedDevice } from './api';
import { deviceSubtitle } from './format';

export interface DeviceRowProps {
  device: PairedDevice;
  first: boolean;
  removing?: boolean;
  onRemove?: () => void;
}

export function DeviceRow({ device, first, removing = false, onRemove }: DeviceRowProps) {
  const subtitle = deviceSubtitle(device);
  return (
    <View style={styles.row} testID={`device-${device.id}`}>
      {!first ? <View style={styles.separator} /> : null}
      <Icon name="iphone" size={20} color={colors.text} style={styles.icon} />
      <View style={styles.body} accessible accessibilityLabel={`${device.name}, ${subtitle}`}>
        <Text style={styles.title} numberOfLines={1}>
          {device.name}
        </Text>
        <View style={styles.subtitleLine}>
          {device.current ? <StatusDot tone="green" size={7} /> : null}
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
      </View>
      {device.current || !onRemove ? null : removing ? (
        <ActivityIndicator color={colors.text3} style={styles.spinner} />
      ) : (
        <Pressable
          onPress={onRemove}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${device.name}`}
          testID={`remove-${device.id}`}
          style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
        >
          <Text style={styles.removeText}>Remove</Text>
        </Pressable>
      )}
    </View>
  );
}

const TEXT_LEFT = 16 + 22 + 14;

const styles = StyleSheet.create({
  row: { minHeight: layout.groupRowHeight + 8, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 },
  separator: { position: 'absolute', top: 0, right: 0, left: TEXT_LEFT, height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline },
  icon: { width: 22, marginRight: 4 },
  body: { flex: 1, paddingVertical: 10, gap: 2 },
  title: { fontSize: 17, fontWeight: '400', letterSpacing: -0.3, color: colors.text },
  subtitleLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  subtitle: { ...type.secondary, color: colors.text2 },
  remove: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: colors.fill },
  pressed: { opacity: 0.6 },
  removeText: { fontSize: 15, fontWeight: '500', color: TEXT_COLORS.red },
  spinner: { marginRight: 12 },
});
