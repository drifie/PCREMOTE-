/**
 * Quick actions: GET /api/pc/actions, run with POST /api/pc/actions/:id/run.
 * confirm → native alert first. Foreground runs return exit code + output (toast, or the result sheet when there
 * is output); background runs return "started". `pc.action.started/finished` keep the spinners in sync
 * (also for runs started from another phone) and report background actions that stop.
 * A foreground run answers only when the process exits (up to its own timeout, minutes or more): the POST waits
 * ACTION_RUN_TIMEOUT_MS. If the phone stops waiting first, the pill stays busy and the PC's `pc.action.finished`
 * for that run reports the result instead.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, useApi } from '@/shared/api';
import { useBusEvent, useConnection } from '@/shared/events';
import { errorMessage, haptic, toast } from '@/core/ui';
import { confirmAsync } from '../confirm';
import { actionLabel, describeResult, hasOutput, sortActions } from '../format';
import { isPowerAction, POWER_PASSWORD, powerDoneText } from '../powerPassword';
import { pcKeys } from '../keys';
import {
  isBackgroundResult,
  type ActionFinishedEvent,
  type ActionStartedEvent,
  type ForegroundRunResult,
  type PcAction,
  type RunActionResult,
} from '../types';

/** How long the phone waits for a foreground run's answer before handing over to the `pc.action.finished` event. */
export const ACTION_RUN_TIMEOUT_MS = 10 * 60_000;

export function usePcActions() {
  const api = useApi();
  return useQuery({
    queryKey: pcKeys.actions,
    queryFn: async ({ signal }) => sortActions((await api.get<{ items: PcAction[] }>('/api/pc/actions', { signal })).items),
    staleTime: 60_000,
  });
}

/** A finished foreground run shown in the result sheet. */
export interface ShownResult extends ForegroundRunResult {
  name: string;
}

export function useActionRunner() {
  const api = useApi();
  const { pcName, state } = useConnection();
  const pc = pcName || 'your PC';
  /** Requests in flight (spinner on the pill). */
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  /** Background actions running on the PC (green dot on the pill), from the POST response + events. */
  const [live, setLive] = useState<ReadonlySet<string>>(() => new Set());
  const [result, setResult] = useState<ShownResult | null>(null);
  /** Synchronous guard against double taps before the state update lands. */
  const inFlight = useRef(new Set<string>());
  /** Background actions that already finished (event) while this phone's POST was still in flight. */
  const finishedEarly = useRef(new Set<string>());
  /** Confirm alerts that are open — a second tap must not queue a second alert (and a second POST). */
  const confirming = useRef(new Set<string>());
  /** Restart PC / Shutdown PC waiting for the power password in the dialog. */
  const [passwordFor, setPasswordFor] = useState<PcAction | null>(null);
  const [passwordError, setPasswordError] = useState(false);
  /** Latest connection state for `execute` (a POST can resolve after the state changed). */
  const stateRef = useRef(state);
  /** Foreground runs whose POST timed out on the phone while still running on the PC: id → label. */
  const awaiting = useRef(new Map<string, string>());
  /** Foreground runs whose `finished` event came while this phone's POST was still pending (in case it then times out). */
  const finishedFg = useRef(new Map<string, Partial<ActionFinishedEvent>>());

  // The dot is only trustworthy while the event stream is continuous: a `pc.action.finished` missed while offline
  // would leave it on forever (there is no "running actions" endpoint to reconcile with). Tapping again still gets
  // the server's 409 "already running" if it really is. Cleared while rendering the state change (no effect round trip).
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    if (state !== 'online') setLive((prev) => (prev.size ? new Set() : prev));
  }

  // In the same commit as the render that cleared the dot: a POST resolving after it must see the new state.
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    if (state !== 'online') {
      // Their `finished` event may be missed while offline: stop waiting (a new tap gets 409 "already running").
      if (awaiting.current.size) {
        const ids = [...awaiting.current.keys()];
        awaiting.current.clear();
        for (const id of ids) inFlight.current.delete(id);
        setBusy((prev) => ids.reduce((acc, id) => toggle(acc, id, false), prev));
      }
    }
  }, [state]);

  /** Toast for a foreground run reported by its `finished` event (the POST timed out on the phone). */
  const reportFinished = useCallback((label: string, data: Partial<ActionFinishedEvent>) => {
    if (data.error) {
      haptic('error');
      toast.error(`Couldn’t run ${label}`, data.error);
    } else if (data.timedOut) {
      haptic('error');
      toast.error(`${label} timed out`, `It ran too long on ${pc} and was stopped.`);
    } else if (data.exitCode === 0) {
      haptic('success');
      toast.success(`${label} done`);
    } else {
      haptic('error');
      toast.error(`${label} failed`, typeof data.exitCode === 'number' ? `Exit code ${data.exitCode}` : undefined);
    }
  }, [pc]);

  useBusEvent('pc.action', (event) => {
    const data = event.data as Partial<ActionStartedEvent & ActionFinishedEvent> | null;
    if (!data || typeof data.actionId !== 'string') return;
    const id = data.actionId;
    if (event.topic === 'pc.action.started') {
      setLive((prev) => toggle(prev, id, true));
      return;
    }
    if (event.topic === 'pc.action.finished' && !data.background) {
      const label = awaiting.current.get(id);
      if (label === undefined) {
        // Still waiting for this phone's POST: keep the result in case that POST times out.
        if (inFlight.current.has(id)) finishedFg.current.set(id, data);
        return;
      }
      awaiting.current.delete(id);
      inFlight.current.delete(id);
      setBusy((prev) => toggle(prev, id, false));
      reportFinished(label, data);
      return;
    }
    if (event.topic !== 'pc.action.finished' || !data.background) return;
    setLive((prev) => toggle(prev, id, false));
    if (inFlight.current.has(id)) {
      // Started from this phone and the POST is still pending: a start failure is reported by its 500
      // (action_start_failed) — one toast, not two. A real exit is toasted here; the POST must not re-light the dot.
      if (data.error) return;
      finishedEarly.current.add(id);
    }
    const name = data.name ?? 'Action';
    if (data.error) toast.error(`${name} couldn’t start`);
    else if (data.exitCode === 0) toast.info(`${name} finished`);
    else toast.error(`${name} stopped`, typeof data.exitCode === 'number' ? `Exit code ${data.exitCode}` : undefined);
  });

  const execute = useCallback(
    async (action: PcAction, password?: string) => {
      const label = actionLabel(action);
      inFlight.current.add(action.id);
      finishedEarly.current.delete(action.id);
      finishedFg.current.delete(action.id);
      setBusy((prev) => toggle(prev, action.id, true));
      haptic('light');
      let handedOver = false;
      try {
        const r = await api.post<RunActionResult>(
          `/api/pc/actions/${encodeURIComponent(action.id)}/run`,
          password !== undefined ? { password } : undefined,
          { timeoutMs: ACTION_RUN_TIMEOUT_MS },
        );
        if (isBackgroundResult(r)) {
          // Already exited before this response arrived → the event's "finished/stopped" toast says it all.
          if (finishedEarly.current.has(action.id)) return;
          // Only light the dot while the event stream is continuous — otherwise its `finished` event may be missed
          // (HTTP can work while the socket reconnects) and nothing would ever clear it.
          if (stateRef.current === 'online') setLive((prev) => toggle(prev, action.id, true));
          toast.success(`${label} started`);
          return;
        }
        const summary = describeResult(r);
        if (hasOutput(r)) {
          haptic(summary.tone === 'success' ? 'success' : 'error');
          setResult({ ...r, name: action.name });
        } else if (summary.tone === 'success') {
          toast.success(isLock(action) ? `${pcName || 'PC'} locked` : isPowerAction(action) ? powerDoneText(action, pcName) : `${label} done`);
        } else {
          toast.error(`${label} failed`, summary.text);
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === 'timeout' && !action.background) {
          const early = finishedFg.current.get(action.id);
          if (early) {
            reportFinished(label, early);
          } else if (stateRef.current === 'online') {
            // Still running on the PC: keep the spinner; its `pc.action.finished` event reports the result.
            handedOver = true;
            awaiting.current.set(action.id, label);
            toast.info(`${label} is still running`, `You’ll see the result when it finishes on ${pc}.`);
          } else {
            toast.error(`Couldn’t run ${label}`, errorMessage(err, pcName));
          }
        } else if (err instanceof ApiError && err.code === 'action_running') toast.info(`${label} is already running`);
        else toast.error(`Couldn’t run ${label}`, errorMessage(err, pcName));
      } finally {
        finishedEarly.current.delete(action.id);
        finishedFg.current.delete(action.id);
        if (!handedOver) {
          inFlight.current.delete(action.id);
          setBusy((prev) => toggle(prev, action.id, false));
        }
      }
    },
    [api, pc, pcName, reportFinished],
  );

  const run = useCallback(
    async (action: PcAction) => {
      if (inFlight.current.has(action.id) || confirming.current.has(action.id)) return;
      // Restart PC / Shutdown PC: ask for the power password first (dialog in QuickActions).
      if (isPowerAction(action)) {
        setPasswordError(false);
        setPasswordFor(action);
        return;
      }
      if (action.confirm) {
        confirming.current.add(action.id);
        let ok: boolean;
        try {
          ok = await confirmAsync(
            isLock(action)
              ? { title: `Lock ${pc}?`, message: 'You’ll need to sign in on the PC to unlock it.', confirmLabel: 'Lock' }
              : { title: `Run “${action.name}”?`, message: `This runs on ${pc}.`, confirmLabel: 'Run' },
          );
        } finally {
          confirming.current.delete(action.id);
        }
        if (!ok || inFlight.current.has(action.id)) return;
      }
      await execute(action);
    },
    [execute, pc],
  );

  const dismissResult = useCallback(() => setResult(null), []);

  /** Password dialog: wrong code keeps the dialog open with an error; 0561 runs the action. */
  const submitPassword = useCallback(
    async (pw: string): Promise<boolean> => {
      const action = passwordFor;
      if (!action) return false;
      if (pw !== POWER_PASSWORD) {
        haptic('error');
        setPasswordError(true);
        return false;
      }
      if (inFlight.current.has(action.id)) return true;
      setPasswordFor(null);
      setPasswordError(false);
      await execute(action, pw);
      return true;
    },
    [execute, passwordFor],
  );

  const cancelPassword = useCallback(() => {
    setPasswordFor(null);
    setPasswordError(false);
  }, []);

  return { run, busy, live, result, dismissResult, passwordFor, passwordError, submitPassword, cancelPassword };
}

function isLock(action: PcAction): boolean {
  return action.builtIn && action.id === 'lock';
}

function toggle(prev: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
  if (prev.has(id) === on) return prev;
  const next = new Set(prev);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}
