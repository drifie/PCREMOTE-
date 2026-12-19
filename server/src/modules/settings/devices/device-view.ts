import type { Device } from '../../../shared/types.ts';

/** A paired phone as the Settings screen shows it. Only public fields — never token hashes or anything else. */
export interface DeviceView {
  id: string;
  name: string;
  pairedAt: string;
  lastSeenAt: string | null;
  /** True for the phone making this request. */
  current: boolean;
}

export function toDeviceView(d: Device, currentId: string | undefined): DeviceView {
  return {
    id: d.id,
    name: d.name,
    pairedAt: d.pairedAt,
    lastSeenAt: typeof d.lastSeenAt === 'string' ? d.lastSeenAt : null,
    current: currentId !== undefined && d.id === currentId,
  };
}

/** The current phone first, then most recently seen (falling back to pairing time), then id for a stable order. */
export function sortDeviceViews(views: DeviceView[]): DeviceView[] {
  const seen = (v: DeviceView) => v.lastSeenAt ?? v.pairedAt;
  return [...views].sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    const bySeen = seen(b).localeCompare(seen(a));
    return bySeen !== 0 ? bySeen : a.id.localeCompare(b.id);
  });
}
