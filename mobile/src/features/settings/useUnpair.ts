/**
 * "Unpair this phone": confirm → DELETE this phone's device on the PC → forget the PC (PcStore + cache) → Welcome.
 * If the PC already forgot us (401/404, `unpaired`, or /api/core/me has no device) we just finish locally. Only when
 * the PC can't be reached (`network`) do we offer to forget it on this phone anyway (it then stays listed on the PC
 * until removed from another phone); anything else (e.g. `aborted`, a server error) keeps the pairing and says why.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert } from 'react-native';
import { useOptionalPcSession } from '@/core/api';
import { errorMessage, haptic } from '@/core/ui';
import { ApiError, useApi } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { devicePath, settingsKeys, type PairedDevice } from './api';

export interface Unpair {
  /** Shows the confirmation, then unpairs. */
  start: () => void;
  busy: boolean;
}

export function useUnpair(): Unpair {
  const api = useApi();
  const qc = useQueryClient();
  const session = useOptionalPcSession();
  const { pcName } = useConnection();
  const pc = pcName ?? session?.pc?.pcName ?? 'your PC';
  const [busy, setBusy] = useState(false);

  // Signing out is all it takes: the root stack's pairing guard (RootNavigator) then swaps the open screens for
  // Welcome. Navigating here as well would open a second Welcome on top of that one.
  const finish = async () => {
    haptic('success');
    await session?.signOut();
  };

  /** This phone's device id on the PC, or null when the PC doesn't know this token any more. */
  const ownDeviceId = async (): Promise<string | null> => {
    if (session?.pc?.deviceId) return session.pc.deviceId;
    const cached = qc.getQueryData<{ items: PairedDevice[] }>(settingsKeys.devices)?.items.find((d) => d.current);
    if (cached) return cached.id;
    const me = await api.get<{ device: { id: string } | null }>('/api/core/me');
    return me?.device?.id ?? null;
  };

  const unpair = async () => {
    setBusy(true);
    try {
      const id = await ownDeviceId();
      // The PC no longer knows this phone: nothing left to remove there.
      if (id) await api.del(devicePath(id));
      await finish();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 404 || e.code === 'unpaired')) {
        // Already unpaired on the PC (or never had a PC client): nothing to do there.
        await finish();
        return;
      }
      setBusy(false);
      if (e instanceof ApiError && (e.code === 'network' || e.code === 'timeout')) {
        Alert.alert(`Can’t reach ${pc}`, `Forget ${pc} on this phone anyway? It stays in the PC’s list of paired phones until you remove it there.`, [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Forget anyway',
            style: 'destructive',
            onPress: () => {
              setBusy(true);
              void finish();
            },
          },
        ]);
        return;
      }
      Alert.alert('Couldn’t unpair', errorMessage(e, pcName));
    }
  };

  const start = () => {
    if (busy) return;
    haptic('warning');
    Alert.alert('Unpair this phone?', `PC Remote will forget ${pc}. To use it again you’ll need a new pairing code from the PC.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Unpair', style: 'destructive', onPress: () => void unpair() },
    ]);
  };

  return { start, busy };
}
