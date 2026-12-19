/**
 * Settings › Paired phones: every phone paired with the PC (this one marked), remove others, and
 * "Pair another phone" → a big one-time code. `/settings/devices?pair=1` opens straight to a fresh code.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { EmptyState, ErrorState, errorMessage, GroupedRow, GroupedSection, haptic, SheetHeader, SheetScreen, SkeletonRows, toast } from '@/core/ui';
import { useBusEvent, useConnection } from '@/shared/events';
import { pairingDeadline, useCreatePairingCode, useDevices, useRemoveDevice, type PairedDevice, type PairingCode } from './api';
import { DeviceRow } from './DeviceRow';
import { PairingCodeCard } from './PairingCodeCard';
import { useSettingsLive } from './useSettingsLive';

export function DevicesScreen() {
  useSettingsLive();
  const { pcName } = useConnection();
  const devices = useDevices();
  const remove = useRemoveDevice();
  const create = useCreatePairingCode();
  // The code plus its deadline on this phone's clock (the raw `expiresAt` is only used to spot a newer code).
  const [code, setCode] = useState<(PairingCode & { deadline: number }) | null>(null);
  const [replaced, setReplaced] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  // The shown code's raw `expiresAt`, kept in a ref so the WebSocket handlers see it the moment the
  // HTTP reply lands (state from the last render could still hold the old code if our own
  // "created" event arrives before React re-renders).
  const liveExpiry = useRef<string | null>(null);

  const newCode = () => {
    create.mutate(undefined, {
      onSuccess: (c) => {
        haptic('success');
        liveExpiry.current = c.expiresAt;
        setCode({ ...c, deadline: pairingDeadline() });
        setReplaced(false);
      },
      onError: (e) => toast.error('Couldn’t make a code', errorMessage(e, pcName)),
    });
  };

  // Deep link "?pair=1": make a code once on open (the ref keeps a re-render from minting a second one).
  const { pair } = useLocalSearchParams<{ pair?: string }>();
  const autoPaired = useRef(false);
  // Effect Event: always calls the latest `newCode` (fresh create/pcName) without re-running the effect.
  const mintOnOpen = useEffectEvent(() => newCode());
  useEffect(() => {
    if (pair !== '1' || autoPaired.current) return;
    autoPaired.current = true;
    mintOnOpen();
  }, [pair]);

  // Only the newest code works: one made elsewhere (another phone, the PC) retires ours.
  useBusEvent('settings.pairing_code.created', (e) => {
    const expiresAt = (e.data as { expiresAt?: string } | null)?.expiresAt;
    if (liveExpiry.current && expiresAt && expiresAt !== liveExpiry.current) setReplaced(true);
  });

  // The new phone used the code: hide it (it's spent) and say so.
  useBusEvent('core.device.paired', (e) => {
    if (!liveExpiry.current) return;
    liveExpiry.current = null;
    const name = (e.data as { device?: { name?: string } } | null)?.device?.name;
    setCode(null);
    toast.success(name ? `${name} paired` : 'Phone paired');
  });

  const confirmRemove = (d: PairedDevice) => {
    haptic('warning');
    Alert.alert(`Remove ${d.name}?`, 'It’s signed out right away. To use it again it needs a new pairing code.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          setRemovingId(d.id);
          remove.mutate(d.id, {
            onSuccess: () => toast.success(`Removed ${d.name}`),
            onError: (err) => toast.error(`Couldn’t remove ${d.name}`, errorMessage(err, pcName)),
            onSettled: () => setRemovingId(null),
          });
        },
      },
    ]);
  };

  // A failed background refresh keeps the last list (react-query keeps `data` next to the error);
  // the full error state is only for when there is nothing to show.
  let list;
  if (!devices.data) {
    list = devices.isError ? (
      <ErrorState title="Couldn’t load paired phones" error={devices.error} pcName={pcName} onRetry={() => void devices.refetch()} retrying={devices.isFetching} />
    ) : (
      <GroupedSection title="Phones">
        <SkeletonRows count={2} leading />
      </GroupedSection>
    );
  } else if (devices.data.length === 0) {
    list = <EmptyState icon="iphone" title="No paired phones" message="Pair a phone with the code below." />;
  } else {
    list = (
      <GroupedSection title="Phones" footer="Removed phones are signed out right away.">
        {devices.data.map((d, i) => (
          <DeviceRow key={d.id} device={d} first={i === 0} removing={removingId === d.id} onRemove={() => confirmRemove(d)} />
        ))}
      </GroupedSection>
    );
  }

  return (
    <SheetScreen header={<SheetHeader title="Paired phones" onBack={() => router.back()} />} testID="settings-devices">
      {list}
      <GroupedSection title="Add a phone">
        {code ? (
          <PairingCodeCard code={code} deadline={code.deadline} replaced={replaced} creating={create.isPending} onNewCode={newCode} />
        ) : (
          <GroupedRow title="Pair another phone" tone="accent" loading={create.isPending} onPress={newCode} testID="row-pair-another" />
        )}
      </GroupedSection>
    </SheetScreen>
  );
}
