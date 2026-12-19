/** GET /api/pc/status — polled while the PC tab is on screen; `pc.status` events patch it live. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '@/shared/api';
import { useBusEvent } from '@/shared/events';
import { pcKeys, POLL } from '../keys';
import type { PcStatus } from '../types';

function looksLikeStatus(data: unknown): data is PcStatus {
  const d = data as Partial<PcStatus> | null;
  return !!d && typeof d === 'object' && typeof d.cpu === 'object' && typeof d.memory === 'object' && Array.isArray(d.disks);
}

export function usePcStatus(active: boolean) {
  const api = useApi();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: pcKeys.status,
    queryFn: ({ signal }) => api.get<PcStatus>('/api/pc/status', { signal }),
    refetchInterval: active ? POLL.statusMs : false,
    staleTime: 2_000,
  });

  useBusEvent('pc.status', (event) => {
    if (looksLikeStatus(event.data)) queryClient.setQueryData(pcKeys.status, event.data);
    else void queryClient.invalidateQueries({ queryKey: pcKeys.status });
  });

  return query;
}
