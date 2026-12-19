/**
 * Settings › Notifications (design: Notifications in design/out/v2-04-pc-settings.jpg):
 * Allow notifications · Send me (PC is on / Claude finished / Claude needs you) · Delivery › · Send test notification.
 * Switches save at once (optimistic, PUT /api/settings/notifications) and follow changes made elsewhere live.
 */
import { router } from 'expo-router';
import { ErrorState, errorMessage, GroupedRow, GroupedSection, SheetHeader, SheetScreen, SkeletonRows, toast } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { NOTIFICATION_CATEGORIES, useNotificationPrefs, type NotificationCategory, type NotificationPrefsPatch } from './api';
import { useBarkSettings } from './bark-api';
import { barkSummary } from './bark-format';
import { useUpdateNotificationPrefs } from './notifications-api';
import { useSettingsLive } from './useSettingsLive';
import { useTestNotification } from './useTestNotification';

export const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  pc_online: 'PC is on',
  claude_finished: 'Claude finished',
  claude_approval: 'Claude needs you',
};

const TIME_SENSITIVE_NOTE = '“Claude needs you” arrives as Time Sensitive, so it breaks through Focus.';

export function NotificationsScreen() {
  useSettingsLive();
  const { pcName } = useConnection();
  const prefs = useNotificationPrefs();
  const bark = useBarkSettings();
  const update = useUpdateNotificationPrefs();
  const test = useTestNotification(prefs.data);

  const change = (patch: NotificationPrefsPatch, what: string) => {
    update.mutate(patch, {
      onError: (e) => toast.error(`Couldn’t change “${what}”`, errorMessage(e, pcName)),
    });
  };

  let switches;
  if (!prefs.data) {
    switches = prefs.isError ? (
      <ErrorState title="Couldn’t load notification settings" error={prefs.error} pcName={pcName} onRetry={() => void prefs.refetch()} retrying={prefs.isFetching} />
    ) : (
      <>
        <GroupedSection>
          <SkeletonRows count={1} />
        </GroupedSection>
        <GroupedSection title="Send me">
          <SkeletonRows count={3} />
        </GroupedSection>
      </>
    );
  } else {
    const p = prefs.data;
    switches = (
      <>
        <GroupedSection footer={p.enabled ? undefined : `${pcName ?? 'Your PC'} won’t send anything to this iPhone.`}>
          <GroupedRow title="Allow notifications" switchValue={p.enabled} onSwitchChange={(v) => change({ enabled: v }, 'Allow notifications')} testID="row-allow" />
        </GroupedSection>
        <GroupedSection title="Send me" footer={TIME_SENSITIVE_NOTE} testID="group-send-me">
          {NOTIFICATION_CATEGORIES.map((c) => (
            <GroupedRow
              key={c}
              title={CATEGORY_LABELS[c]}
              // Master off: keep each switch's own setting visible (it comes back as it was) but greyed out.
              switchValue={!!p.categories[c]}
              disabled={!p.enabled}
              onSwitchChange={(v) => change({ categories: { [c]: v } }, CATEGORY_LABELS[c])}
              testID={`row-${c}`}
            />
          ))}
        </GroupedSection>
      </>
    );
  }

  const deliveryFooter = bark.data ? deliveryProblem(bark.data, pcName) : undefined;
  const testFooter = prefs.data && !test.canSend ? 'Turn on a notification above to send a test.' : undefined;

  return (
    <SheetScreen header={<SheetHeader title="Notifications" onBack={() => router.back()} />} testID="settings-notifications">
      {switches}
      <GroupedSection footer={deliveryFooter}>
        <GroupedRow
          title="Delivery"
          value={barkSummary(bark.data, pcName) ?? (bark.isError ? 'Unavailable' : null)}
          loading={bark.isPending}
          chevron
          onPress={() => router.push('/settings/delivery')}
          testID="row-delivery"
        />
      </GroupedSection>
      <GroupedSection footer={testFooter}>
        <GroupedRow
          title="Send test notification"
          tone="accent"
          loading={test.sending}
          disabled={!test.canSend}
          onPress={test.send}
          accessibilityLabel="Send test notification"
          testID="row-test"
        />
      </GroupedSection>
    </SheetScreen>
  );
}

/** Why nothing reaches this iPhone, or undefined when Bark is ready. */
function deliveryProblem(view: { configured: boolean; ready: boolean }, pcName: string | null): string | undefined {
  if (!view.configured) return 'Bark isn’t set up yet, so nothing reaches this iPhone.';
  // Set up but not ready: only an older PC server reports that (the current one sets ready = configured).
  if (!view.ready) return `${pcName ?? 'Your PC'} isn’t sending through Bark yet, so nothing reaches this iPhone.`;
  return undefined;
}
