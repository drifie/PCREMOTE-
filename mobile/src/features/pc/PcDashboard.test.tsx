import { notifyManager } from '@tanstack/react-query';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { TetherDetailContext, type TetherDetailControl } from '@/core/connection';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { clearRenderedClients, renderPc as renderWithApp } from './test-utils';
import { mockStatus, pcMocks, resetPcMocks } from './mocks';
import { PcDashboard } from './PcDashboard';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)), getStringAsync: jest.fn(() => Promise.resolve('')) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useIsFocused: () => true }));

// react-query batches notifications on a timer; run them inline so updates land inside act().
notifyManager.setScheduler((cb) => cb());

beforeEach(() => resetPcMocks());
afterEach(() => {
  jest.clearAllMocks();
  clearRenderedClients();
});

function tether() {
  const values = new Map<string, string | null>();
  const control: TetherDetailControl = { set: (o, t) => values.set(o, t), clear: (o) => values.delete(o) };
  return { control, current: () => [...values.values()].at(-1) ?? null };
}

async function renderDashboard(mocks: MockHandlers = pcMocks) {
  const t = tether();
  const r = await renderWithApp(
    <TetherDetailContext.Provider value={t.control}>
      <PcDashboard />
    </TetherDetailContext.Provider>,
    { mocks },
  );
  return { ...r, tether: t };
}

test('renders the design: title, screen preview, stats, quick actions, clipboard', async () => {
  const t = await renderDashboard();
  expect(t.getByText('PC')).toBeTruthy();
  expect(t.getByTestId('screen-preview')).toBeTruthy();
  expect(await t.findByText('23%')).toBeTruthy();
  expect(t.getByText('41%')).toBeTruthy();
  expect(t.getByText('9.8 GB')).toBeTruthy();
  expect(t.getByText('312 GB')).toBeTruthy();
  expect(t.getByText('Disk free')).toBeTruthy();
  expect(await t.findByText('Lock')).toBeTruthy();
  expect(t.getByText('Server')).toBeTruthy();
  expect(t.getByText('VS Code')).toBeTruthy();
  expect(await t.findByText('git push origin main')).toBeTruthy();
  expect(t.getByLabelText('Settings')).toBeTruthy();
});

test('Lock is the first pill (built-in actions first)', async () => {
  const t = await renderDashboard();
  await t.findByText('Lock');
  const ids = t.getAllByRole('button').map((b) => b.props.testID).filter((id?: string) => id?.startsWith('action-'));
  expect(ids[0]).toBe('action-lock');
  expect(ids).toEqual(['action-lock', 'action-restart', 'action-shutdown', 'action-server', 'action-backup', 'action-vscode', 'action-sleep']);
});

test('puts "up 3h 12m" in the Live Tether pill', async () => {
  const t = await renderDashboard();
  await t.findByText('23%');
  await waitFor(() => expect(t.tether.current()).toBe('up 3h 12m'));
});

test('tapping the screen preview opens Screen Peek', async () => {
  const t = await renderDashboard();
  await t.findByText('git push origin main');
  await fireEvent.press(t.getByTestId('screen-preview'));
  expect(router.push).toHaveBeenCalledWith('/pc-screen');
});

test('shows a loading strip before status arrives', async () => {
  let resolve: (v: unknown) => void = () => undefined;
  const t = await renderDashboard({ ...pcMocks, 'GET /api/pc/status': () => new Promise((r) => (resolve = r)) });
  expect(t.getByTestId('stats-loading')).toBeTruthy();
  await act(async () => resolve(mockStatus()));
  expect(await t.findByText('23%')).toBeTruthy();
});

test('status error → message + Try again recovers', async () => {
  let fail = true;
  const t = await renderDashboard({
    ...pcMocks,
    'GET /api/pc/status': () => {
      if (fail) throw new ApiError(0, 'network', 'offline');
      return mockStatus();
    },
  });
  expect(await t.findByTestId('stats-error')).toBeTruthy();
  expect(t.getByText(/Can’t reach LAPTOP/)).toBeTruthy();
  fail = false;
  await fireEvent.press(t.getByTestId('stats-retry'));
  expect(await t.findByText('23%')).toBeTruthy();
});

test('live pc.status events replace the numbers', async () => {
  const t = await renderDashboard();
  await t.findByText('23%');
  const next = mockStatus();
  next.cpu.usagePercent = 77;
  await act(async () => t.events.emit('pc.status', next));
  expect(await t.findByText('77%')).toBeTruthy();
});

test('a pc.status event without a full snapshot triggers a refetch', async () => {
  let cpu = 23;
  const t = await renderDashboard({ ...pcMocks, 'GET /api/pc/status': () => ({ ...mockStatus(), cpu: { ...mockStatus().cpu, usagePercent: cpu } }) });
  await t.findByText('23%');
  cpu = 64;
  await act(async () => t.events.emit('pc.status', { changed: true }));
  expect(await t.findByText('64%')).toBeTruthy();
});

test('pull-to-refresh refetches everything in the PC section', async () => {
  let calls = 0;
  const t = await renderDashboard({ ...pcMocks, 'GET /api/pc/status': () => (calls++, mockStatus()) });
  await t.findByText('23%');
  const before = calls;
  const scroll = t.root!.queryAll((n) => !!n.props.refreshControl)[0];
  await act(async () => {
    await scroll.props.refreshControl.props.onRefresh();
  });
  expect(calls).toBeGreaterThan(before);
});

test('a failing refresh after a good snapshot keeps the numbers but marks them stale; recovery clears it', async () => {
  let fail = false;
  const t = await renderDashboard({
    ...pcMocks,
    'GET /api/pc/status': () => {
      if (fail) throw new ApiError(0, 'network', 'offline');
      return mockStatus();
    },
  });
  await t.findByText('23%');
  expect(t.queryByTestId('stats-stale')).toBeNull();
  fail = true;
  await act(async () => {
    await t.queryClient.refetchQueries({ queryKey: ['pc', 'status'] }).catch(() => undefined);
  });
  expect(await t.findByTestId('stats-stale')).toHaveTextContent(/^Last updated /);
  expect(t.getByText('23%')).toBeTruthy();
  expect(t.queryByTestId('stats-error')).toBeNull();
  expect(t.getByTestId('stat-cpu').props.accessibilityLabel).toMatch(/last updated/);
  fail = false;
  await act(async () => {
    await t.queryClient.refetchQueries({ queryKey: ['pc', 'status'] });
  });
  await waitFor(() => expect(t.queryByTestId('stats-stale')).toBeNull());
});
