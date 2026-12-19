/**
 * PC tab root (design: PC in design/out/v2-01-core-trio-b.jpg).
 * TopBar (Live Tether "● LAPTOP · up 3h 12m", gear) · Large Title "PC" · live screen preview hero → /pc-screen ·
 * CPU / GPU / RAM / Disk free · Quick actions · Shared clipboard. Polls only while the tab is on screen.
 */
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { useSetTetherDetail } from '@/core/connection';
import { Screen, SettingsButton, TopBar } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { ClipboardRow } from './components/ClipboardRow';
import { QuickActions } from './components/QuickActions';
import { ScreenPreview } from './components/ScreenPreview';
import { StatsGrid } from './components/StatsGrid';
import { uptimeDetail } from './format';
import { usePcStatus } from './hooks/usePcStatus';
import { useScreenActive } from './hooks/useScreenActive';
import { pcKeys } from './keys';

export function PcDashboard() {
  const active = useScreenActive();
  const { pcName } = useConnection();
  const queryClient = useQueryClient();
  const status = usePcStatus(active);
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useSetTetherDetail(uptimeDetail(status.data));

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    setRefreshKey((k) => k + 1);
    try {
      await queryClient.refetchQueries({ queryKey: pcKeys.all, type: 'active' });
    } finally {
      setRefreshing(false);
    }
  }, [queryClient]);

  return (
    <Screen title="PC" topBar={<TopBar right={<SettingsButton />} />} onRefresh={onRefresh} refreshing={refreshing} testID="pc-dashboard">
      <ScreenPreview active={active} refreshKey={refreshKey} onPress={() => router.push('/pc-screen')} />
      <StatsGrid
        status={status.data}
        loading={status.isPending}
        error={status.error}
        pcName={pcName}
        onRetry={() => void status.refetch()}
        retrying={status.isFetching}
        staleSince={status.isError && status.data ? status.dataUpdatedAt : null}
      />
      <QuickActions />
      <ClipboardRow active={active} />
    </Screen>
  );
}
