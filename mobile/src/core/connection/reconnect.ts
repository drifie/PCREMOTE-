/** "Reconnect now" — provided by ConnectionProvider, used by the offline Live Tether pill. No-op outside the provider. */
import { createContext, useContext } from 'react';

export const ReconnectContext = createContext<() => void>(() => undefined);

/** Ask the socket to reconnect now (e.g. tapping an offline tether pill). */
export function useReconnect(): () => void {
  return useContext(ReconnectContext);
}
