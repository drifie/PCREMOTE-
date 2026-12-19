/**
 * Live connection CONTRACT — implemented by Core (WebSocket /ws + reconnect), consumed by every section.
 * The server forwards every backend bus event as { type: 'event', topic, data, at }.
 * Topics: docs/api-reference.md. ORCHESTRATOR-OWNED: read, never edit.
 */
import { createContext, useContext, useEffect, useEffectEvent } from 'react';

export interface BusEvent {
  topic: string;
  data: unknown;
  at: string;
}

export interface EventSource {
  /** prefix "claude" receives "claude" and every "claude.*" topic; "*" receives everything. Returns unsubscribe. */
  subscribe(prefix: string, fn: (event: BusEvent) => void): () => void;
}

export const EventsContext = createContext<EventSource | null>(null);

/** Subscribe for the component's lifetime; always calls the latest `fn`. */
export function useBusEvent(prefix: string, fn: (event: BusEvent) => void): void {
  const source = useContext(EventsContext);
  const onEvent = useEffectEvent(fn);
  useEffect(() => {
    if (!source) return;
    return source.subscribe(prefix, (e) => onEvent(e));
  }, [source, prefix]);
}

/** What the Live Tether pill shows. */
export type ConnectionState = 'unpaired' | 'connecting' | 'online' | 'offline';

export interface ConnectionInfo {
  state: ConnectionState;
  /** PC hostname, e.g. "LAPTOP". */
  pcName: string | null;
  /** Short status for the tether pill, e.g. "1 running", "up 3h 12m". Sections may set it via setDetail. */
  detail: string | null;
}

export const ConnectionContext = createContext<ConnectionInfo>({ state: 'connecting', pcName: null, detail: null });

export function useConnection(): ConnectionInfo {
  return useContext(ConnectionContext);
}
