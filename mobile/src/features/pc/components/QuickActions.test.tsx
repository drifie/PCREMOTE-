import { notifyManager } from '@tanstack/react-query';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Alert, Pressable, type AlertButton } from 'react-native';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import { ConnectionContext, type ConnectionState } from '@/shared/events';
import type { MockHandlers } from '@/shared/mock';
import { clearRenderedClients, renderPc as renderWithApp } from '../test-utils';
import { pcMocks, resetPcMocks } from '../mocks';
import { QuickActions } from './QuickActions';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)), getStringAsync: jest.fn(() => Promise.resolve('')) }));

let alertSpy: jest.SpyInstance;
let success: jest.SpyInstance;
let error: jest.SpyInstance;
let info: jest.SpyInstance;

// react-query batches notifications on a timer; run them inline so updates land inside act().
notifyManager.setScheduler((cb) => cb());

beforeEach(() => {
  resetPcMocks();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  success = jest.spyOn(toast, 'success');
  error = jest.spyOn(toast, 'error');
  info = jest.spyOn(toast, 'info');
});
afterEach(() => {
  clearRenderedClients();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  toast.dismiss();
});

/** Mocks that record every run request. */
function recording(extra: MockHandlers = {}) {
  const runs: string[] = [];
  const base = pcMocks['POST /api/pc/actions/:id/run'];
  const mocks: MockHandlers = {
    ...pcMocks,
    'POST /api/pc/actions/:id/run': (req) => {
      runs.push(req.params.id);
      return base(req);
    },
    ...extra,
  };
  return { runs, mocks };
}

/** Press the alert button with this text (the alert spy captured the buttons). */
async function answerAlert(text: string) {
  const buttons = alertSpy.mock.calls.at(-1)?.[2] as AlertButton[];
  await act(async () => buttons.find((b) => b.text === text)?.onPress?.());
}

test('background action runs straight away → "Server started" + green live dot', async () => {
  const { runs, mocks } = recording();
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-server'));
  await waitFor(() => expect(success).toHaveBeenCalledWith('Server started'));
  expect(runs).toEqual(['server']);
  expect(alertSpy).not.toHaveBeenCalled();
  expect(t.getByTestId('action-server-live')).toBeTruthy();
});

test('confirm actions ask first; Cancel runs nothing', async () => {
  const { runs, mocks } = recording();
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-lock'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalled());
  expect(alertSpy.mock.calls[0][0]).toBe('Lock LAPTOP?');
  await answerAlert('Cancel');
  expect(runs).toEqual([]);
});

test('Lock → confirm → runs → "LAPTOP locked"', async () => {
  const { runs, mocks } = recording();
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-lock'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalled());
  await answerAlert('Lock');
  await waitFor(() => expect(success).toHaveBeenCalledWith('LAPTOP locked'));
  expect(runs).toEqual(['lock']);
});

test('Restart PC: password dialog, wrong code keeps it open, 0561 runs with the password → "LAPTOP is restarting"', async () => {
  const calls: { id: string; body: unknown }[] = [];
  const base = pcMocks['POST /api/pc/actions/:id/run'];
  const mocks: MockHandlers = {
    ...pcMocks,
    'POST /api/pc/actions/:id/run': (req) => {
      calls.push({ id: req.params.id, body: req.body });
      return base(req);
    },
  };
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-restart'));
  expect(await t.findByTestId('power-password-dialog')).toBeTruthy();
  expect(alertSpy).not.toHaveBeenCalled();
  // wrong password
  await fireEvent.changeText(t.getByTestId('power-password-input'), '0000');
  await fireEvent.press(t.getByTestId('power-password-submit'));
  expect(await t.findByTestId('power-password-error')).toBeTruthy();
  expect(calls).toEqual([]);
  expect(t.getByTestId('power-password-dialog')).toBeTruthy();
  // right password
  await fireEvent.changeText(t.getByTestId('power-password-input'), '0561');
  await fireEvent.press(t.getByTestId('power-password-submit'));
  await waitFor(() => expect(success).toHaveBeenCalledWith('LAPTOP is restarting'));
  expect(calls).toEqual([{ id: 'restart', body: { password: '0561' } }]);
  expect(t.queryByTestId('power-password-dialog')).toBeNull();
});

test('Shutdown PC: Cancel closes the dialog and runs nothing', async () => {
  const { runs, mocks } = recording();
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-shutdown'));
  expect(await t.findByTestId('power-password-dialog')).toBeTruthy();
  await fireEvent.press(t.getByTestId('power-password-cancel'));
  expect(t.queryByTestId('power-password-dialog')).toBeNull();
  expect(runs).toEqual([]);
});

test('a foreground action with output opens the result sheet (exit code, output, copy)', async () => {
  const t = await renderWithApp(<QuickActions />, { mocks: pcMocks });
  await fireEvent.press(await t.findByTestId('action-backup'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalled());
  expect(alertSpy.mock.calls[0][0]).toBe('Run “Backup”?');
  await answerAlert('Run');
  expect(await t.findByTestId('action-result')).toBeTruthy();
  expect(t.getByTestId('action-result-summary')).toHaveTextContent('Exit code 0 · 4.2 s');
  expect(t.getByTestId('action-result-stdout')).toHaveTextContent(/Done: 1,838 files/);
  await fireEvent.press(t.getByTestId('action-result-copy'));
  await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith(expect.stringContaining('Done: 1,838 files')));
  await fireEvent.press(t.getByTestId('sheet-close'));
  await waitFor(() => expect(t.queryByTestId('action-result')).toBeNull());
});

test('non-zero exit without output → error toast with the exit code', async () => {
  const { mocks } = recording({
    'POST /api/pc/actions/:id/run': ({ params }) => ({ actionId: params.id, exitCode: 3, stdout: '', stderr: '', durationMs: 900, timedOut: false, truncated: false }),
  });
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-lock'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalled());
  await answerAlert('Lock');
  await waitFor(() => expect(error).toHaveBeenCalledWith('Lock failed', 'Exit code 3 · 900 ms'));
});

test('409 action_running → "already running"; other errors → error toast', async () => {
  let status = 409;
  const { mocks } = recording({
    'POST /api/pc/actions/:id/run': () => {
      throw status === 409 ? new ApiError(409, 'action_running', '"Server" is already running') : new ApiError(500, 'action_start_failed', 'Could not start "Server" (ENOENT)');
    },
  });
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-server'));
  await waitFor(() => expect(info).toHaveBeenCalledWith('Server is already running'));
  status = 500;
  await fireEvent.press(t.getByTestId('action-server'));
  await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t run Server', 'Could not start "Server" (ENOENT)'));
});

test('shows a spinner while the request is in flight and ignores double taps', async () => {
  let finish: (v: unknown) => void = () => undefined;
  const { runs, mocks } = recording();
  mocks['POST /api/pc/actions/:id/run'] = (req) => {
    runs.push(req.params.id);
    return new Promise((r) => (finish = r));
  };
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-server'));
  expect(await t.findByTestId('action-server-busy')).toBeTruthy();
  await fireEvent.press(t.getByTestId('action-server'));
  expect(runs).toEqual(['server']);
  await act(async () => finish({ actionId: 'server', started: true, pid: 1 }));
  await waitFor(() => expect(t.queryByTestId('action-server-busy')).toBeNull());
});

test('pc.action events: started → live dot; background finished → dot clears + toast', async () => {
  const t = await renderWithApp(<QuickActions />, { mocks: pcMocks });
  await t.findByTestId('action-vscode');
  await act(async () => t.events.emit('pc.action.started', { actionId: 'vscode', name: 'VS Code', pid: 42, background: true }));
  expect(t.getByTestId('action-vscode-live')).toBeTruthy();
  await act(async () =>
    t.events.emit('pc.action.finished', { actionId: 'vscode', name: 'VS Code', background: true, exitCode: 0, durationMs: 5000, timedOut: false }),
  );
  expect(t.queryByTestId('action-vscode-live')).toBeNull();
  expect(info).toHaveBeenCalledWith('VS Code finished');
  await act(async () =>
    t.events.emit('pc.action.finished', { actionId: 'server', name: 'Server', background: true, exitCode: 1, durationMs: 10, timedOut: false }),
  );
  expect(error).toHaveBeenCalledWith('Server stopped', 'Exit code 1');
  // Foreground finishes are answered by the POST itself — no extra toast.
  await act(async () => t.events.emit('pc.action.finished', { actionId: 'lock', name: 'Lock PC', background: false, exitCode: 0, durationMs: 10, timedOut: false }));
  expect(info).toHaveBeenCalledTimes(1);
  // Malformed events are ignored.
  await act(async () => t.events.emit('pc.action.started', null));
});

test('background start failure on this phone → exactly one error toast (the POST reports it, not the event)', async () => {
  let fail: (e: unknown) => void = () => undefined;
  const { mocks } = recording({ 'POST /api/pc/actions/:id/run': () => new Promise((_, reject) => (fail = reject)) });
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-server'));
  await t.findByTestId('action-server-busy');
  // The server publishes the finished event first, then rejects the POST.
  await act(async () =>
    t.events.emit('pc.action.finished', { actionId: 'server', name: 'Server', background: true, exitCode: null, durationMs: 0, timedOut: false, error: 'start_failed' }),
  );
  await act(async () => fail(new ApiError(500, 'action_start_failed', 'Could not start "Server" (ENOENT)')));
  await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
  expect(error).toHaveBeenCalledWith('Couldn’t run Server', 'Could not start "Server" (ENOENT)');
  expect(t.queryByTestId('action-server-live')).toBeNull();
});

test('a start failure from another phone is still toasted from the event', async () => {
  const t = await renderWithApp(<QuickActions />, { mocks: pcMocks });
  await t.findByTestId('action-server');
  await act(async () =>
    t.events.emit('pc.action.finished', { actionId: 'server', name: 'Server', background: true, exitCode: null, durationMs: 0, timedOut: false, error: 'start_failed' }),
  );
  expect(error).toHaveBeenCalledWith('Server couldn’t start');
});

test('a background action that exits before its POST returns → "stopped" toast, no "started", no stale dot', async () => {
  let finish: (v: unknown) => void = () => undefined;
  const { mocks } = recording({ 'POST /api/pc/actions/:id/run': () => new Promise((r) => (finish = r)) });
  const t = await renderWithApp(<QuickActions />, { mocks });
  await fireEvent.press(await t.findByTestId('action-server'));
  await t.findByTestId('action-server-busy');
  await act(async () => t.events.emit('pc.action.started', { actionId: 'server', name: 'Server', pid: 7, background: true }));
  await act(async () =>
    t.events.emit('pc.action.finished', { actionId: 'server', name: 'Server', background: true, exitCode: 1, durationMs: 30, timedOut: false }),
  );
  await act(async () => finish({ actionId: 'server', started: true, pid: 7 }));
  await waitFor(() => expect(t.queryByTestId('action-server-busy')).toBeNull());
  expect(error).toHaveBeenCalledWith('Server stopped', 'Exit code 1');
  expect(success).not.toHaveBeenCalled();
  expect(t.queryByTestId('action-server-live')).toBeNull();
});

test('live dots clear when the live connection drops (a missed finished event can’t leave them on)', async () => {
  function Harness() {
    const [state, setState] = useState<ConnectionState>('online');
    return (
      <ConnectionContext.Provider value={{ state, pcName: 'LAPTOP', detail: null }}>
        <QuickActions />
        <Pressable testID="go-offline" onPress={() => setState('offline')} />
      </ConnectionContext.Provider>
    );
  }
  const t = await renderWithApp(<Harness />, { mocks: pcMocks });
  await t.findByTestId('action-vscode');
  await act(async () => t.events.emit('pc.action.started', { actionId: 'vscode', name: 'VS Code', pid: 42, background: true }));
  expect(t.getByTestId('action-vscode-live')).toBeTruthy();
  await fireEvent.press(t.getByTestId('go-offline'));
  expect(t.queryByTestId('action-vscode-live')).toBeNull();
});

test('a background run while the live connection is not online → "started" toast but no live dot', async () => {
  function Harness() {
    return (
      <ConnectionContext.Provider value={{ state: 'connecting', pcName: 'LAPTOP', detail: null }}>
        <QuickActions />
      </ConnectionContext.Provider>
    );
  }
  const { runs, mocks } = recording();
  const t = await renderWithApp(<Harness />, { mocks });
  await fireEvent.press(await t.findByTestId('action-server'));
  await waitFor(() => expect(success).toHaveBeenCalledWith('Server started'));
  expect(runs).toEqual(['server']);
  await waitFor(() => expect(t.queryByTestId('action-server-busy')).toBeNull());
  expect(t.queryByTestId('action-server-live')).toBeNull();
});

test('a double tap on a confirm action shows one alert and runs once', async () => {
  const { runs, mocks } = recording();
  const t = await renderWithApp(<QuickActions />, { mocks });
  const backup = await t.findByTestId('action-backup');
  await fireEvent.press(backup);
  await fireEvent.press(t.getByTestId('action-backup'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalled());
  expect(alertSpy).toHaveBeenCalledTimes(1);
  await answerAlert('Run');
  expect(await t.findByTestId('action-result')).toBeTruthy();
  expect(runs).toEqual(['backup']);
  expect(info).not.toHaveBeenCalled();
  // The alert is closed now — the next tap asks again.
  await fireEvent.press(t.getByTestId('action-backup'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
});

test('loading → empty state when the PC has no actions', async () => {
  let resolve: (v: unknown) => void = () => undefined;
  const t = await renderWithApp(<QuickActions />, { mocks: { 'GET /api/pc/actions': () => new Promise((r) => (resolve = r)) } });
  expect(t.getByTestId('quick-actions-loading')).toBeTruthy();
  await act(async () => resolve({ items: [], nextCursor: null }));
  expect(await t.findByTestId('quick-actions-empty')).toBeTruthy();
});

test('error → Try again loads the actions', async () => {
  let fail = true;
  const t = await renderWithApp(<QuickActions />, {
    mocks: {
      ...pcMocks,
      'GET /api/pc/actions': (req) => {
        if (fail) throw new ApiError(500, 'internal_error', 'Internal error');
        return pcMocks['GET /api/pc/actions'](req);
      },
    },
  });
  expect(await t.findByTestId('quick-actions-error')).toBeTruthy();
  fail = false;
  await fireEvent.press(t.getByText('Try again'));
  expect(await t.findByTestId('action-lock')).toBeTruthy();
});

test('pills have accessible names and hints', async () => {
  const t = await renderWithApp(<QuickActions />, { mocks: pcMocks });
  const lock = await t.findByTestId('action-lock');
  expect(lock.props.accessibilityLabel).toBe('Lock');
  expect(lock.props.accessibilityHint).toBe('Asks before running on the PC');
  expect(t.getByTestId('action-server').props.accessibilityHint).toBe('Runs on the PC');
});

describe('foreground run longer than the phone waits (client timeout)', () => {
  const timeout = () => Promise.reject(new ApiError(0, 'timeout', 'The PC took too long to answer.'));

  test('pill stays busy, no "can’t reach" error; the PC’s finished event reports the result', async () => {
    const { runs, mocks } = recording({ 'POST /api/pc/actions/:id/run': (req) => (runs.push(req.params.id), timeout()) });
    const t = await renderWithApp(<QuickActions />, { mocks });
    await fireEvent.press(await t.findByTestId('action-backup'));
    await answerAlert('Run');
    await waitFor(() => expect(info).toHaveBeenCalledWith('Backup is still running', expect.stringContaining('when it finishes')));
    expect(error).not.toHaveBeenCalled();
    expect(t.getByTestId('action-backup-busy')).toBeTruthy();
    // A second tap while it still runs sends nothing (no 409, no second run).
    await fireEvent.press(t.getByTestId('action-backup'));
    expect(runs).toEqual(['backup']);
    await act(async () =>
      t.events.emit('pc.action.finished', { actionId: 'backup', name: 'Backup', background: false, exitCode: 0, durationMs: 95_000, timedOut: false }),
    );
    expect(success).toHaveBeenCalledWith('Backup done');
    expect(t.queryByTestId('action-backup-busy')).toBeNull();
  });

  test('failure / server-side timeout from the event → error toast', async () => {
    const { mocks } = recording({ 'POST /api/pc/actions/:id/run': timeout });
    const t = await renderWithApp(<QuickActions />, { mocks });
    await fireEvent.press(await t.findByTestId('action-backup'));
    await answerAlert('Run');
    await waitFor(() => expect(info).toHaveBeenCalled());
    await act(async () =>
      t.events.emit('pc.action.finished', { actionId: 'backup', name: 'Backup', background: false, exitCode: null, durationMs: 60_000, timedOut: true }),
    );
    expect(error).toHaveBeenCalledWith('Backup timed out', expect.stringContaining('LAPTOP'));
    expect(t.queryByTestId('action-backup-busy')).toBeNull();
  });

  test('finished event before the POST gives up → reported once, nothing left busy', async () => {
    let fail: (e: unknown) => void = () => undefined;
    const { mocks } = recording({ 'POST /api/pc/actions/:id/run': () => new Promise((_, reject) => (fail = reject)) });
    const t = await renderWithApp(<QuickActions />, { mocks });
    await fireEvent.press(await t.findByTestId('action-backup'));
    await answerAlert('Run');
    await t.findByTestId('action-backup-busy');
    await act(async () =>
      t.events.emit('pc.action.finished', { actionId: 'backup', name: 'Backup', background: false, exitCode: 2, durationMs: 20_000, timedOut: false }),
    );
    expect(error).not.toHaveBeenCalled();
    await act(async () => fail(new ApiError(0, 'timeout', 'The PC took too long to answer.')));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Backup failed', 'Exit code 2'));
    expect(error).toHaveBeenCalledTimes(1);
    expect(info).not.toHaveBeenCalled();
    expect(t.queryByTestId('action-backup-busy')).toBeNull();
  });

  test('going offline while waiting clears the spinner (its event could be missed)', async () => {
    function Harness() {
      const [state, setState] = useState<ConnectionState>('online');
      return (
        <ConnectionContext.Provider value={{ state, pcName: 'LAPTOP', detail: null }}>
          <QuickActions />
          <Pressable testID="go-offline" onPress={() => setState('offline')} />
        </ConnectionContext.Provider>
      );
    }
    const { mocks } = recording({ 'POST /api/pc/actions/:id/run': timeout });
    const t = await renderWithApp(<Harness />, { mocks });
    await fireEvent.press(await t.findByTestId('action-backup'));
    await answerAlert('Run');
    await waitFor(() => expect(info).toHaveBeenCalled());
    expect(t.getByTestId('action-backup-busy')).toBeTruthy();
    await fireEvent.press(t.getByTestId('go-offline'));
    expect(t.queryByTestId('action-backup-busy')).toBeNull();
  });
});
