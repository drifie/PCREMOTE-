/**
 * The Settings sheet (design: Settings in design/out/v2-04-pc-settings.jpg):
 * This PC · Security (Face ID Lock, Paired phones) · Notifications · Advanced · About · Unpair this phone.
 */
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { hostOf, useOptionalPcSession } from '@/core/api';
import { useCoreInfo } from '@/core/connection';
import { GroupedRow, GroupedSection, SheetHeader, SheetScreen } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { useDevices, useNotificationPrefs } from './api';
import { connectionLine, notificationsSummary } from './format';
import { useLockToggle } from './useLockToggle';
import { useSettingsLive } from './useSettingsLive';
import { useUnpair } from './useUnpair';

/** This app's version (app.json "version"). */
export function appVersion(): string {
  return Constants.expoConfig?.version ?? '—';
}

export function closeSheet(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function SettingsHome() {
  useSettingsLive();
  const connection = useConnection();
  const session = useOptionalPcSession();
  const info = useCoreInfo();
  const devices = useDevices();
  const prefs = useNotificationPrefs();
  const lock = useLockToggle();
  const unpair = useUnpair();

  const pcName = connection.pcName ?? info.data?.hostname ?? session?.pc?.pcName ?? 'Your PC';
  const line = connectionLine(connection.state, session?.pc ? hostOf(session.pc.baseUrl) : null);
  const phoneCount = devices.data ? String(devices.data.length) : null;

  return (
    <SheetScreen header={<SheetHeader title="Settings" onClose={closeSheet} />} testID="settings-home">
      <GroupedSection title="This PC">
        <GroupedRow
          icon="desktopcomputer"
          title={pcName}
          subtitle={line.text}
          subtitleDot={line.tone}
          chevron
          onPress={() => router.push('/settings/pc')}
          accessibilityLabel={`${pcName}, ${line.text}`}
          testID="row-pc"
        />
      </GroupedSection>

      <GroupedSection title="Security" footer={lock.note ?? undefined}>
        <GroupedRow icon="faceid" title={`${lock.label} Lock`} switchValue={lock.value} onSwitchChange={lock.onChange} disabled={lock.disabled} testID="row-lock" />
        <GroupedRow
          icon="iphone"
          title="Paired phones"
          value={phoneCount}
          loading={devices.isPending}
          chevron
          onPress={() => router.push('/settings/devices')}
          testID="row-devices"
        />
      </GroupedSection>

      <GroupedSection title="Notifications">
        <GroupedRow
          icon="bell"
          title="Notifications"
          value={notificationsSummary(prefs.data)}
          chevron
          onPress={() => router.push('/settings/notifications')}
          testID="row-notifications"
        />
      </GroupedSection>

      <GroupedSection title="Advanced">
        <GroupedRow icon="slider.horizontal.3" title="Connection & delivery" chevron onPress={() => router.push('/settings/delivery')} testID="row-delivery" />
      </GroupedSection>

      <GroupedSection title="About">
        <GroupedRow icon="info.circle" title="Version" value={appVersion()} testID="row-version" />
      </GroupedSection>

      <GroupedSection>
        <GroupedRow
          title="Unpair this phone"
          tone="destructive"
          loading={unpair.busy}
          onPress={unpair.start}
          testID="row-unpair"
        />
      </GroupedSection>
    </SheetScreen>
  );
}
