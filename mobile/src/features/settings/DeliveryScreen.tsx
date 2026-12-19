/**
 * Settings › Connection & delivery: how notifications reach this iPhone. The PC pushes through Bark, so this is the
 * Bark server URL + device key (secure entry; the PC only ever shows it masked), a short how-to, save
 * (PUT /api/settings/bark), a test, and the PC connection this all runs over.
 */
import { router, usePreventRemove } from 'expo-router';
import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View, type TextInputInstance } from 'react-native';
import { hostOf, useOptionalPcSession } from '@/core/api';
import { CircleButton, ErrorState, errorMessage, GroupedRow, GroupedSection, haptic, SheetHeader, SheetScreen, SkeletonRows, toast } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { colors, layout } from '@/shared/tokens';
import { useNotificationPrefs } from './api';
import { useBarkSettings, useSaveBark, type BarkPatch, type BarkView } from './bark-api';
import { barkStatus, DEFAULT_BARK_SERVER, maskForDisplay } from './bark-format';
import { DeliveryHero, SetupSteps } from './DeliveryParts';
import { FieldRow } from './FieldRow';
import { connectionLine } from './format';
import { useBarkForm } from './useBarkForm';
import { useSettingsLive } from './useSettingsLive';
import { useTestNotification } from './useTestNotification';

export const DELIVERY_TITLE = 'Connection & delivery';

function keyPlaceholder(view: BarkView | undefined): string {
  if (view?.deviceKeySet && view.deviceKey) return `Saved · ${maskForDisplay(view.deviceKey)}`;
  if (view?.source.deviceKey === 'config') return 'From the PC’s config';
  return 'Paste your Bark key or URL';
}

function serverPlaceholder(view: BarkView | undefined): string {
  return view?.source.server === 'config' ? 'From the PC’s config' : DEFAULT_BARK_SERVER;
}

export function DeliveryScreen() {
  useSettingsLive();
  const connection = useConnection();
  const pcName = connection.pcName;
  const session = useOptionalPcSession();
  const bark = useBarkSettings();
  const prefs = useNotificationPrefs();
  const save = useSaveBark();
  const form = useBarkForm(bark.data);
  const [showErrors, setShowErrors] = useState(false);

  /** `keepServer`: only the key was sent (removal), so an unsaved server edit must survive the reset. */
  const submit = async (patch: BarkPatch, success: string, opts: { keepServer?: boolean; note?: string } = {}): Promise<boolean> => {
    try {
      await save.mutateAsync(patch);
      if (opts.keepServer) form.resetKey();
      else form.reset();
      setShowErrors(false);
      haptic('success');
      if (opts.note) toast.success(success, opts.note);
      else toast.success(success);
      return true;
    } catch (e) {
      toast.error('Couldn’t save', errorMessage(e, pcName));
      return false;
    }
  };

  /** Save the edits; false when there is nothing valid to save (and says why). */
  const saveEdits = async (): Promise<boolean> => {
    if (!form.dirty) return true;
    if (!form.valid) {
      setShowErrors(true);
      haptic('error');
      return false;
    }
    return submit(form.patch(), 'Delivery saved');
  };

  const test = useTestNotification(prefs.data, { before: saveEdits });

  // Unsaved edits: any way of leaving (back button, edge swipe, swiping the sheet down) asks first.
  usePreventRemove(form.dirty, ({ repeat }) => {
    Alert.alert('Discard changes?', 'Your Bark changes haven’t been saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: repeat },
    ]);
  });
  const keyRef = useRef<TextInputInstance>(null);

  const removeKey = () => {
    haptic('warning');
    const pc = pcName ?? 'Your PC';
    Alert.alert('Remove the Bark key?', `${pc} stops sending notifications to this iPhone until you add a key again.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          // Only the key goes out; a server typed but not saved yet stays in the field (and keeps Save lit).
          const note = form.serverDirty ? 'Your server change isn’t saved yet.' : undefined;
          void submit({ deviceKey: '' }, 'Bark key removed', { keepServer: true, note });
        },
      },
    ]);
  };

  const saveButton = save.isPending ? (
    <View style={styles.saving} accessibilityLabel="Saving" accessibilityRole="progressbar" testID="delivery-saving">
      <ActivityIndicator color="#FFFFFF" />
    </View>
  ) : (
    <CircleButton icon="checkmark" label="Save" variant="accent" disabled={!form.dirty} onPress={() => void saveEdits()} testID="delivery-save" />
  );

  const line = connectionLine(connection.state, session?.pc ? hostOf(session.pc.baseUrl) : null);
  const showServerError = showErrors && form.serverError;
  const showKeyError = showErrors && form.keyError;

  let body;
  if (!bark.data) {
    body = bark.isError ? (
      <ErrorState title="Couldn’t load delivery settings" error={bark.error} pcName={pcName} onRetry={() => void bark.refetch()} retrying={bark.isFetching} />
    ) : (
      <GroupedSection title="Bark">
        <SkeletonRows count={2} />
      </GroupedSection>
    );
  } else {
    const view = bark.data;
    const status = barkStatus(view, pcName);
    const fieldFooter = showServerError ? `Server: ${form.serverError}` : showKeyError ? `Device key: ${form.keyError}` : undefined;
    body = (
      <>
        <DeliveryHero {...status} />
        <GroupedSection title="Bark" footer={fieldFooter} testID="group-bark">
          <FieldRow
            first
            label="Server"
            value={form.server}
            onChangeText={form.setServer}
            placeholder={serverPlaceholder(view)}
            keyboardType="url"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => keyRef.current?.focus()}
            invalid={!!showServerError}
            onBlur={() => form.serverError && setShowErrors(true)}
            accessibilityHint="The Bark server address, like https://api.day.app"
            testID="field-server"
          />
          <FieldRow
            inputRef={keyRef}
            label="Device key"
            value={form.deviceKey}
            onChangeText={(t) => {
              if (form.setDeviceKey(t)) toast.info('Filled in from your Bark URL', 'Server and key were picked out of it.');
            }}
            placeholder={keyPlaceholder(view)}
            secure
            invalid={!!showKeyError}
            onBlur={() => form.keyError && setShowErrors(true)}
            onSubmitEditing={() => void saveEdits()}
            accessibilityHint={view.deviceKeySet ? 'A key is saved. Type a new one to replace it.' : 'Paste the key or the whole URL from Bark'}
            testID="field-key"
          />
        </GroupedSection>

        <GroupedSection footer={testFooter(prefs, test.canSend)}>
          <GroupedRow
            title={form.dirty ? 'Save & send test notification' : 'Send test notification'}
            tone="accent"
            loading={test.sending || save.isPending}
            disabled={!test.canSend}
            onPress={test.send}
            testID="row-test"
          />
        </GroupedSection>

        <GroupedSection title="How to set it up" footer={setupFooter(pcName)}>
          <SetupSteps />
        </GroupedSection>
      </>
    );
  }

  return (
    <SheetScreen keyboard header={<SheetHeader title={DELIVERY_TITLE} onBack={() => router.back()} right={saveButton} />} testID="settings-delivery">
      {body}
      <GroupedSection title="Connection">
        <GroupedRow
          icon="desktopcomputer"
          title={pcName ?? session?.pc?.pcName ?? 'Your PC'}
          subtitle={line.text}
          subtitleDot={line.tone}
          chevron
          onPress={() => router.push('/settings/pc')}
          testID="row-connection"
        />
      </GroupedSection>
      {bark.data?.deviceKeySet ? (
        <GroupedSection>
          <GroupedRow title="Remove Bark key" tone="destructive" disabled={save.isPending} onPress={removeKey} testID="row-remove-key" />
        </GroupedSection>
      ) : null}
    </SheetScreen>
  );
}

/** Why the test row is greyed out, if it is. */
function testFooter(prefs: { data?: unknown; isError: boolean }, canSend: boolean): string | undefined {
  if (prefs.data && !canSend) return 'Turn on notifications in Settings › Notifications to send a test.';
  if (!prefs.data && prefs.isError) return 'Couldn’t load your notification switches, so a test can’t be sent.';
  return undefined;
}

/** Under the setup steps: what they don't already say (which Bark servers work). */
function setupFooter(pcName: string | null): string {
  return `The default server, api.day.app, works as is. A self-hosted Bark server on ${pcName ?? 'your PC'} or your tailnet works too.`;
}

const styles = StyleSheet.create({
  saving: { width: layout.circleButton, height: layout.circleButton, borderRadius: layout.circleButton / 2, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
});
