/**
 * Inset-grouped sections (Settings only): white, radius 22, no borders, hairlines between rows.
 *   <GroupedSection title="Security">
 *     <GroupedRow icon="faceid" title="Face ID Lock" switchValue={on} onSwitchChange={setOn} />
 *     <GroupedRow icon="iphone" title="Paired phones" value="2" chevron onPress={…} />
 *   </GroupedSection>
 */
import { Children, createContext, isValidElement, useContext, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, layout, radius, type } from '@/shared/tokens';
import { TEXT_COLORS } from './textColors';
import { Icon, type IconName } from './Icon';
import { StatusDot, type DotTone } from './StatusDot';
import { Switch } from './Switch';

const FirstRow = createContext(true);

export interface GroupedSectionProps {
  title?: string;
  footer?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function GroupedSection({ title, footer, children, style, testID }: GroupedSectionProps) {
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={[styles.section, style]} testID={testID}>
      {title ? (
        <Text style={styles.header} accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      <View style={styles.group}>
        {rows.map((row, i) => (
          <FirstRow.Provider key={row.key ?? i} value={i === 0}>
            {row}
          </FirstRow.Provider>
        ))}
      </View>
      {footer ? <Text style={styles.footer}>{footer}</Text> : null}
    </View>
  );
}

export interface GroupedRowProps {
  title: string;
  icon?: IconName;
  subtitle?: string | null;
  /** Dot before the subtitle ("● Online via Tailscale"). */
  subtitleDot?: DotTone;
  value?: string | null;
  chevron?: boolean;
  /** Renders a green switch on the right. */
  switchValue?: boolean;
  onSwitchChange?: (value: boolean) => void;
  /** default · destructive (red, centred) · accent (cobalt action text). */
  tone?: 'default' | 'destructive' | 'accent';
  align?: 'left' | 'center';
  accessory?: ReactNode;
  loading?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
}

export function GroupedRow({
  title,
  icon,
  subtitle,
  subtitleDot,
  value,
  chevron = false,
  switchValue,
  onSwitchChange,
  tone = 'default',
  align,
  accessory,
  loading = false,
  disabled = false,
  onPress,
  accessibilityLabel,
  testID,
}: GroupedRowProps) {
  const first = useContext(FirstRow);
  const hasSwitch = switchValue !== undefined;
  const centered = (align ?? (tone === 'destructive' ? 'center' : 'left')) === 'center';
  const titleColor = tone === 'destructive' ? TEXT_COLORS.red : tone === 'accent' ? TEXT_COLORS.accent : colors.text;
  const textLeft = 16 + (icon ? 22 + 14 : 0);

  const content = (
    <>
      {!first ? <View style={[styles.separator, { left: textLeft }]} /> : null}
      {icon ? <Icon name={icon} size={20} color={colors.text} style={styles.icon} /> : null}
      <View style={[styles.body, centered && styles.centered]}>
        <Text style={[styles.title, { color: titleColor }, tone === 'accent' && styles.accentTitle]} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <View style={styles.subtitleLine}>
            {subtitleDot ? <StatusDot tone={subtitleDot} size={7} /> : null}
            <Text style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
        ) : null}
      </View>
      {loading ? <ActivityIndicator color={colors.text3} /> : null}
      {value && !loading ? (
        <Text style={styles.value} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {accessory}
      {hasSwitch ? (
        <Switch value={!!switchValue} onValueChange={onSwitchChange} disabled={disabled} accessibilityLabel={title} testID={testID ? `${testID}-switch` : undefined} />
      ) : null}
      {chevron ? <Icon name="chevron.right" size={14} color={colors.glyph} weight="semibold" style={styles.chevron} /> : null}
    </>
  );

  if (!onPress || hasSwitch) {
    return (
      <View style={styles.row} testID={testID} accessible={!hasSwitch} accessibilityLabel={hasSwitch ? undefined : accessibilityLabel ?? [title, subtitle, value].filter(Boolean).join(', ')}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? [title, subtitle, value].filter(Boolean).join(', ')}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      testID={testID}
      style={({ pressed }) => [styles.row, pressed && styles.pressed, disabled && styles.disabled]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { marginHorizontal: 16, marginBottom: 22 },
  header: { ...type.sectionHeader, fontWeight: '500', color: colors.text2, marginLeft: 20, marginBottom: 8 },
  group: { backgroundColor: colors.surface, borderRadius: radius.group, overflow: 'hidden' },
  footer: { ...type.caption, color: colors.text3, marginHorizontal: 20, marginTop: 8 },
  row: { minHeight: layout.groupRowHeight, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 },
  pressed: { backgroundColor: 'rgba(17,18,20,0.05)' },
  disabled: { opacity: 0.45 },
  icon: { width: 22, marginRight: 4 },
  body: { flex: 1, paddingVertical: 10, gap: 2 },
  centered: { alignItems: 'center' },
  title: { fontSize: 17, fontWeight: '400', letterSpacing: -0.3 },
  accentTitle: { fontWeight: '500' },
  subtitleLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  subtitle: { ...type.secondary, color: colors.text2 },
  value: { fontSize: 17, color: colors.text3, maxWidth: '50%' },
  chevron: { marginLeft: -2 },
  separator: { position: 'absolute', top: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline },
});
