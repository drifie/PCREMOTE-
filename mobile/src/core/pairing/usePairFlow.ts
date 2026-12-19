/**
 * The two-step pairing flow as a hook (UI-free, tested on its own):
 *   1. address → GET /api/health on that PC ("Found LAPTOP on your Tailscale network")
 *   2. six digits → POST /api/pair { code, deviceName } → onPaired({ baseUrl, token, deviceId, pcName })
 * Wrong / expired codes clear the cells and shake them; pairing_locked counts down Retry-After before codes
 * are accepted again (the server burns the active code when it locks, so the screen then asks for a new one);
 * a lost connection keeps the digits so "Try again" can resend them.
 */
import { useMutation } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '@/shared/api';
import { createPairingClient } from '../api/ApiProvider';
import { fallbackUrls, normalizeBaseUrl, tailscaleUrls } from '../api/address';
import type { PcRecord } from '../api/store';
import { haptic } from '../ui/haptics';
import { addressErrorText, CODE_LENGTH, codeError, HEALTH_TIMEOUT_MS, isPcRemote, phoneName, sanitizeCode, type CodeError, type HealthInfo, type PairResponse } from './logic';
import { useCountdown } from './useCountdown';

export type PairStep = 'address' | 'code';

export interface PairFlowOptions {
  onPaired: (pc: PcRecord) => void | Promise<void>;
  /** Tests: the client for a typed address (default: real HTTP, or the mocks in mock mode). */
  createClient?: (baseUrl: string) => ApiClient;
  now?: () => number;
  /** Start by checking this address (and pre-type these digits) — mock-mode screenshots only; see PairScreen. */
  seed?: { address?: string; code?: string };
}

interface Target {
  baseUrl: string;
  pc: HealthInfo;
}

export function usePairFlow({ onPaired, createClient = createPairingClient, now = Date.now, seed }: PairFlowOptions) {
  const [step, setStep] = useState<PairStep>('address');
  const [address, setAddressState] = useState(seed?.address ?? '');
  const [addressError, setAddressError] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [code, setCodeState] = useState('');
  const [error, setError] = useState<CodeError | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [shake, setShake] = useState(0);
  const [pairing, setPairing] = useState(false);
  /** The PC locked pairing, which also burned its code: the next attempt needs a fresh `npm run pair`. */
  const [needsNewCode, setNeedsNewCode] = useState(false);
  /** Synchronous double-submit guard (state is stale within one render: autofill/paste can fire twice). */
  const inFlight = useRef(false);
  const stepStartedAt = useRef(0);
  const lockedSec = useCountdown(lockedUntil, now);

  const health = useMutation({
    mutationFn: async (baseUrl: string) => {
      const body = await createClient(baseUrl).get<unknown>('/api/health', { timeoutMs: HEALTH_TIMEOUT_MS });
      if (!isPcRemote(body)) throw new ApiError(200, 'wrong_app', 'That address isn’t running PC Remote.');
      return body;
    },
  });

  const pair = useMutation({
    mutationFn: ({ baseUrl, digits }: { baseUrl: string; digits: string }) =>
      createClient(baseUrl).post<PairResponse>('/api/pair', { code: digits, deviceName: phoneName() }),
  });

  // Retry-After ran out: codes are accepted again (adjusted during the render that sees the countdown reach 0).
  if (lockedUntil !== null && lockedSec === 0) {
    setLockedUntil(null);
    setError(null);
  }

  const check = useCallback(
    (input: string, thenCode?: string) => {
      const baseUrl = normalizeBaseUrl(input);
      if (!baseUrl) {
        setAddressError(input.trim() ? 'That doesn’t look like a PC name or IP address.' : 'Type your PC’s Tailscale name or IP address.');
        return;
      }
      setAddressError(null);
      health.mutate(baseUrl, {
        onSuccess: (pc) => {
          setTarget({ baseUrl, pc });
          setCodeState(sanitizeCode(thenCode ?? ''));
          setError(null);
          stepStartedAt.current = now();
          setStep('code');
        },
        onError: (e) => {
          haptic('error');
          setAddressError(addressErrorText(e, baseUrl));
        },
      });
    },
    [health, now],
  );

  const submit = useCallback(
    (digits: string) => {
      if (!target || inFlight.current || lockedUntil !== null || digits.length !== CODE_LENGTH) return;
      inFlight.current = true;
      setError(null);
      setPairing(true);
      pair.mutate(
        { baseUrl: target.baseUrl, digits },
        {
          onSuccess: async (res) => {
            if (!res?.token || !res.device?.id) {
              inFlight.current = false;
              setPairing(false);
              setError({ kind: 'other', text: `Something went wrong on ${target.pc.hostname}. Try again.` });
              return;
            }
            haptic('success');
            try {
              // Also keep the PC's other Tailscale addresses (MagicDNS survives an IP change) to fall back on.
              const altUrls = fallbackUrls(target.baseUrl, tailscaleUrls(target.baseUrl, target.pc.tailscale));
              await onPaired({ baseUrl: target.baseUrl, token: res.token, deviceId: res.device.id, pcName: target.pc.hostname, ...(altUrls.length ? { altUrls } : {}) });
            } catch {
              inFlight.current = false;
              setPairing(false);
              setError({ kind: 'other', text: 'Paired, but this phone couldn’t save it. Try again.' });
            }
          },
          onError: (e) => {
            inFlight.current = false;
            setPairing(false);
            const err = codeError(e, target.pc.hostname, now() - stepStartedAt.current);
            setError(err);
            haptic('error');
            if (err.kind === 'network' || err.kind === 'other') return; // keep the digits for "Try again"
            setCodeState('');
            setShake((n) => n + 1);
            if (err.kind === 'locked') {
              setLockedUntil(now() + (err.retryAfterSec ?? 0) * 1000);
              setNeedsNewCode(true);
            }
          },
        },
      );
    },
    [target, lockedUntil, pair, onPaired, now],
  );

  const setCode = useCallback(
    (input: string) => {
      if (lockedUntil !== null || inFlight.current) return;
      const digits = sanitizeCode(input);
      setCodeState(digits);
      if (digits.length > 0 && error && error.kind !== 'locked') setError(null);
      if (digits.length > 0) setNeedsNewCode(false); // typing again: they have the new code
      if (digits.length === CODE_LENGTH) submit(digits);
    },
    [lockedUntil, error, submit],
  );

  const setAddress = useCallback((v: string) => {
    setAddressState(v);
    setAddressError(null);
  }, []);

  /** Code step → address step. Returns false on the address step (the screen leaves). */
  const back = useCallback(() => {
    if (step !== 'code' || pairing) return step === 'code';
    setStep('address');
    setCodeState('');
    setError(null);
    setLockedUntil(null);
    setNeedsNewCode(false);
    pair.reset();
    return true;
  }, [step, pairing, pair]);

  // Mock-mode screenshots: jump straight to the code step.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !seed?.address) return;
    seeded.current = true;
    check(seed.address, seed.code);
  }, [seed, check]);

  return {
    step,
    address,
    setAddress,
    addressError,
    checking: health.isPending,
    checkAddress: () => check(address),
    pc: target?.pc ?? null,
    baseUrl: target?.baseUrl ?? null,
    code,
    setCode,
    pairing,
    error,
    needsNewCode,
    lockedSec,
    locked: lockedUntil !== null,
    shake,
    retry: () => submit(code),
    back,
  };
}

export type PairFlow = ReturnType<typeof usePairFlow>;
