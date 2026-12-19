/**
 * The paired-PC session: loads PcStore on launch, exposes status + pc, signIn (after pairing) and signOut
 * (unpair / token revoked). A 401 for the current token (emitUnpaired) signs out, which sends the app back to /welcome.
 */
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { isMockMode } from './config';
import { PcStore, type PcRecord, type PcStoreLike } from './store';
import { onUnpaired } from './unpaired';

export type PcSessionStatus = 'loading' | 'unpaired' | 'paired';

export interface PcSession {
  status: PcSessionStatus;
  pc: PcRecord | null;
  /** Save the newly paired PC and enter the app. */
  signIn(pc: PcRecord): Promise<void>;
  /** Forget the PC (token, address) and clear cached data. */
  signOut(): Promise<void>;
  /**
   * Same PC, same token, other address (it moved, e.g. a new Tailscale IP) or a new list of fallback addresses.
   * Saved; cached data is kept (it holds no addresses). No-op when nothing changed or the pairing changed meanwhile.
   */
  updateAddresses(baseUrl: string, altUrls: string[]): Promise<void>;
}

/** The PC mock mode pretends to be paired with (matches the design: LAPTOP on Tailscale). */
export const MOCK_PC: PcRecord = { baseUrl: 'http://laptop.tail1234.ts.net:7420', token: 'mock-token', deviceId: 'dev-iphone', pcName: 'LAPTOP' };

const PcSessionContext = createContext<PcSession | null>(null);

export interface PcSessionProviderProps {
  children: ReactNode;
  store?: PcStoreLike;
  mock?: boolean;
}

export function PcSessionProvider({ children, store = PcStore, mock = isMockMode() }: PcSessionProviderProps) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<{ status: PcSessionStatus; pc: PcRecord | null }>(() =>
    mock ? { status: 'paired', pc: MOCK_PC } : { status: 'loading', pc: null },
  );

  useEffect(() => {
    if (mock) return;
    let alive = true;
    store.load().then((pc) => {
      if (alive) setState(pc ? { status: 'paired', pc } : { status: 'unpaired', pc: null });
    });
    return () => {
      alive = false;
    };
  }, [mock, store]);

  const session = useMemo<PcSession>(() => {
    const signOut = async () => {
      setState({ status: 'unpaired', pc: null });
      queryClient.clear();
      if (!mock) await store.clear().catch(() => undefined);
    };
    return {
      ...state,
      signIn: async (pc) => {
        if (!mock) await store.save(pc);
        queryClient.clear();
        setState({ status: 'paired', pc });
      },
      signOut,
      updateAddresses: async (baseUrl, altUrls) => {
        const cur = state.pc;
        if (!cur || mock) return;
        const same = cur.baseUrl === baseUrl && (cur.altUrls ?? []).join('\n') === altUrls.join('\n');
        if (same) return;
        const next: PcRecord = { baseUrl, token: cur.token, deviceId: cur.deviceId, pcName: cur.pcName, ...(altUrls.length ? { altUrls } : {}) };
        await store.save(next).catch(() => undefined);
        setState((s) => (s.pc && s.pc.token === cur.token ? { status: 'paired', pc: next } : s));
      },
    };
  }, [state, store, mock, queryClient]);

  // Only the CURRENT pairing's token signs out: a stale 401 from a request made with an old token is ignored.
  useEffect(
    () =>
      onUnpaired((token) => {
        if (token !== undefined && token !== session.pc?.token) return;
        void session.signOut();
      }),
    [session],
  );

  return <PcSessionContext.Provider value={session}>{children}</PcSessionContext.Provider>;
}

export function usePcSession(): PcSession {
  const s = useContext(PcSessionContext);
  if (!s) throw new Error('usePcSession() used outside <PcSessionProvider>');
  return s;
}

/** Like usePcSession() but null outside the provider (for components also rendered in plain tests). */
export function useOptionalPcSession(): PcSession | null {
  return useContext(PcSessionContext);
}
