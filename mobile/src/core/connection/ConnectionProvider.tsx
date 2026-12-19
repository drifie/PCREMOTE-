/**
 * Live connection to the PC: provides EventsContext (useBusEvent) and ConnectionContext (useConnection) for the app.
 * - Real: LiveSocket to /ws, pause in background, reconnect on foreground, refresh everything after a reconnect
 *   (multi-page lists with one request each — reconnect-refresh.ts)
 *   (the only foreground refetch — query focus refetch is off so a resume doesn't fetch twice),
 *   check the token when the PC stays unreachable (a revoked token answers 401 → unpaired).
 * - Mock mode: always online as LAPTOP, events from getMockEvents().
 * pcName comes from GET /api/core/info (falls back to the name saved at pairing).
 * The PC's other addresses (GET /api/core/info, core.network.changed) are saved as fallbacks; when the socket goes
 * offline they are probed and the app switches to the one that answers as the same PC (fallback.ts).
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { useApi, type ApiClient } from '@/shared/api';
import { ConnectionContext, EventsContext, type ConnectionInfo, type ConnectionState, type EventSource } from '@/shared/events';
import { createPairingClient } from '../api/ApiProvider';
import { wsUrlFor } from '../api/address';
import { isMockMode } from '../api/config';
import { usePcSession } from '../api/session';
import { emitUnpaired } from '../api/unpaired';
import { fallbacksFromNetwork, findMovedPc } from './fallback';
import { createEventHub } from './hub';
import { getMockEvents } from './mock-events';
import { ReconnectContext } from './reconnect';
import { refreshAfterReconnect } from './reconnect-refresh';
import { LiveSocket, type LiveSocketOptions, type WebSocketLike } from './socket';
import { TetherDetailContext, type TetherDetailControl } from './tether';

/** GET /api/core/info (server/src/core/module.ts). */
export interface CoreInfo {
  app: 'pc-remote';
  version: string;
  hostname: string;
  startedAt: string;
  uptimeSec: number;
  port: number;
  addresses: { kind: string; host: string; port: number; url: string; listening: boolean }[];
  listening: string[];
  tailscale: { ip: string; dnsName: string | null } | null;
}

export const coreInfoKey = ['core', 'info'] as const;

/** Shared query for /api/core/info (PC name, version, uptime, addresses). */
export function useCoreInfo(enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: coreInfoKey, queryFn: ({ signal }) => api.get<CoreInfo>('/api/core/info', { signal }), enabled, staleTime: 60_000 });
}

export { useReconnect } from './reconnect';

export interface ConnectionProviderProps {
  children: ReactNode;
  /** Tests: fake WebSocket factory and faster timings. */
  socketOptions?: Partial<Pick<LiveSocketOptions, 'heartbeatMs' | 'pongTimeoutMs' | 'connectTimeoutMs' | 'minDelayMs' | 'maxDelayMs' | 'offlineAfter'>> & {
    createSocket?: (url: string) => WebSocketLike;
    /** Client for probing the PC's other addresses (GET /api/health); default: plain HTTP without a token. */
    createProbeClient?: (baseUrl: string) => ApiClient;
  };
}

export function ConnectionProvider({ children, socketOptions }: ConnectionProviderProps) {
  const mock = isMockMode();
  const session = usePcSession();
  const { status, pc } = session;
  // The latest session for async work that outlives a render (probeMoved re-reads it after an await).
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const api = useApi();
  const queryClient = useQueryClient();
  const hub = useMemo(() => (mock ? null : createEventHub()), [mock]);
  const events: EventSource = mock ? getMockEvents() : hub!;

  const [socketState, setSocketState] = useState<ConnectionState>(mock ? 'online' : 'connecting');
  const socketRef = useRef<LiveSocket | null>(null);
  const apiRef = useRef(api);
  useEffect(() => {
    apiRef.current = api;
  }, [api]);
  const optsRef = useRef(socketOptions);

  const baseUrl = pc?.baseUrl;
  const token = pc?.token;

  /** Offline: is the PC answering on one of its other addresses? Then switch there (the socket restarts on it). */
  const probing = useRef(false);
  const probeMoved = useEffectEvent(async () => {
    const cur = sessionRef.current.pc;
    if (probing.current || !cur?.altUrls?.length) return;
    probing.current = true;
    try {
      const moved = await findMovedPc(cur, optsRef.current?.createProbeClient ?? createPairingClient);
      const now = sessionRef.current.pc;
      // Only if nothing changed meanwhile (back online on the old address, re-paired, unpaired).
      if (moved && now && now.token === cur.token && now.baseUrl === cur.baseUrl && socketRef.current?.currentState !== 'online') {
        await sessionRef.current.updateAddresses(moved.baseUrl, moved.altUrls);
      }
    } finally {
      probing.current = false;
    }
  });

  useEffect(() => {
    if (mock || !hub || !baseUrl || !token) return;
    let probed = false;
    const socket = new LiveSocket({
      ...optsRef.current,
      url: wsUrlFor(baseUrl, token),
      onEvent: (e) => hub.publish(e),
      onState: (s) => {
        setSocketState(s);
        if (s === 'online') probed = false;
        // Unreachable for a while: if the token was revoked meanwhile, /api/core/me answers 401 → unpaired.
        if (s === 'offline' && !probed) {
          probed = true;
          apiRef.current.get('/api/core/me').catch(() => undefined);
        }
        // Every time it goes offline (each foreground return / Reconnect tap retries): has the PC moved?
        if (s === 'offline') void probeMoved();
      },
      // The socket is the ONE "refresh after being away" trigger (react-query's refetchOnWindowFocus is off):
      // after a reconnect (incl. every return to the foreground) refetch everything; on the first connect only
      // what failed while the PC was unreachable.
      onOpen: ({ reconnected }) => {
        // Multi-page lists refresh with one request each, not page by page (see reconnect-refresh).
        if (reconnected) void refreshAfterReconnect(queryClient);
        else void queryClient.invalidateQueries({ predicate: (q) => q.state.status === 'error' });
      },
      onRevoked: () => emitUnpaired(token),
    });
    socketRef.current = socket;
    socket.start();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') socket.resume();
      else if (next === 'background') socket.pause();
    });
    return () => {
      sub.remove();
      socket.stop();
      if (socketRef.current === socket) socketRef.current = null;
      setSocketState('connecting');
    };
  }, [mock, hub, baseUrl, token, queryClient]);

  const paired = mock || status === 'paired';
  const info = useCoreInfo(paired && !!pc);

  // Keep the PC's other addresses (best first) as fallbacks: from /api/core/info and whenever its network changes.
  const saveFallbacks = useEffectEvent((addresses: unknown) => {
    const cur = sessionRef.current.pc;
    if (mock || !cur) return;
    const alt = fallbacksFromNetwork(cur.baseUrl, addresses);
    if (alt) void sessionRef.current.updateAddresses(cur.baseUrl, alt);
  });
  useEffect(() => {
    if (info.data) saveFallbacks(info.data.addresses);
  }, [info.data]);
  useEffect(() => {
    if (!hub) return;
    return hub.subscribe('core.network', (e) => saveFallbacks((e.data as { addresses?: unknown } | null)?.addresses));
  }, [hub]);

  const [detail, setDetail] = useState<{ owner: string; text: string | null } | null>(null);
  const tether = useMemo<TetherDetailControl>(
    () => ({
      set: (owner, text) => setDetail({ owner, text }),
      clear: (owner) => setDetail((d) => (d && d.owner === owner ? null : d)),
    }),
    [],
  );

  const state: ConnectionState = mock ? 'online' : status === 'unpaired' ? 'unpaired' : status === 'loading' ? 'connecting' : socketState;
  const pcName = info.data?.hostname ?? pc?.pcName ?? null;
  const connection = useMemo<ConnectionInfo>(() => ({ state, pcName, detail: detail?.text ?? null }), [state, pcName, detail]);
  const reconnect = useMemo(() => () => socketRef.current?.resume(), []);

  return (
    <EventsContext.Provider value={events}>
      <TetherDetailContext.Provider value={tether}>
        <ReconnectContext.Provider value={reconnect}>
          <ConnectionContext.Provider value={connection}>{children}</ConnectionContext.Provider>
        </ReconnectContext.Provider>
      </TetherDetailContext.Provider>
    </EventsContext.Provider>
  );
}
