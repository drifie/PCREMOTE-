/**
 * Sessions list: rendering from mocks, filters, navigation, live events, loading / empty / error states,
 * pagination and the tether detail. Side effects mocked: expo-router, haptics, navigation focus.
 */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { TetherDetailContext, type TetherDetailControl } from '@/core/connection';
import { ApiError } from '@/shared/api';
import type { MockHandlers, MockRequest } from '@/shared/mock';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { createClaudeMocks, samplePermissions, sampleSessions } from '../mocks';
import type { SessionSummary } from '../types';
import { SessionsScreen } from './SessionsScreen';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) } }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

afterEach(() => jest.clearAllMocks());

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
/** First host element (depth-first) matching `pred` — for the list's refresh control / scroll view. */
function findHost(root: Node, pred: (n: Node) => boolean): Node {
  const stack: (Node | string)[] = [root];
  while (stack.length) {
    const n = stack.shift()!;
    if (typeof n === 'string') continue;
    if (pred(n)) return n;
    stack.push(...n.children);
  }
  throw new Error('host element not found');
}

/** The list's scroll view (the RN jest mock passes the FlatList props through to it). */
function scrollView(t: { container: unknown }): Node {
  return findHost(t.container as Node, (n) => n.type === 'RCTScrollView' && typeof n.props.onEndReached === 'function');
}

function tether(): TetherDetailControl & { value: string | null } {
  const c = {
    value: null as string | null,
    set: jest.fn((_o: string, text: string | null) => {
      c.value = text;
    }),
    clear: jest.fn(() => {
      c.value = null;
    }),
  };
  return c;
}

async function renderScreen(mocks: MockHandlers = createClaudeMocks(), control = tether()) {
  const t = await renderWithApp(
    <TetherDetailContext.Provider value={control}>
      <SessionsScreen />
    </TetherDetailContext.Provider>,
    { mocks },
  );
  return { ...t, control };
}

test('design rows: project, time, status dot summary — with the "Needs you" line from the pending permission', async () => {
  const t = await renderScreen();
  expect(await t.findByText('portfolio-site')).toBeTruthy();
  expect(t.getByText('Sessions')).toBeTruthy();
  expect(t.getByText('Updating the contact form validation')).toBeTruthy();
  expect(t.getByText('Needs you – wants to run npm test')).toBeTruthy();
  expect(t.getByText('All 1,202 tests pass')).toBeTruthy();
  expect(t.getByText('now')).toBeTruthy();
  expect(t.getByText('2m')).toBeTruthy();
  expect(t.getByTestId('session-row-s2').props.accessibilityLabel).toBe('invoice-tool, Needs you, 2m, Needs you – wants to run npm test');
  // amber count on the "Needs you" pill
  expect(t.getByRole('tab', { name: 'Needs you, 1' })).toBeTruthy();
});

test('the tether pill says "1 running" while the screen is shown', async () => {
  const t = await renderScreen();
  await t.findByText('portfolio-site');
  await waitFor(() => expect(t.control.value).toBe('1 running'));
});

test('filters: Active and Needs you, with calm empty states', async () => {
  const t = await renderScreen();
  await t.findByText('portfolio-site');
  await fireEvent.press(t.getByRole('tab', { name: 'Active' }));
  expect(t.getByText('portfolio-site')).toBeTruthy();
  expect(t.getByText('invoice-tool')).toBeTruthy();
  expect(t.queryByText('pc-remote')).toBeNull();
  await fireEvent.press(t.getByRole('tab', { name: 'Needs you, 1' }));
  expect(t.getByText('invoice-tool')).toBeTruthy();
  expect(t.queryByText('portfolio-site')).toBeNull();

  const quiet = await renderScreen(createClaudeMocks({ sessions: sampleSessions().filter((s) => s.status !== 'running' && s.status !== 'waiting_approval'), permissions: [] }));
  await quiet.findByText('pc-remote');
  await fireEvent.press(quiet.getByRole('tab', { name: 'Needs you' }));
  expect(quiet.getByText('All clear')).toBeTruthy();
  await fireEvent.press(quiet.getByRole('tab', { name: 'Active' }));
  expect(quiet.getByText('Nothing running')).toBeTruthy();
});

test('tap a row → chat; + → New Session; Saved Prompts link → prompts; gear → Settings', async () => {
  const t = await renderScreen();
  await t.findByText('portfolio-site');
  await fireEvent.press(t.getByTestId('session-row-s2'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 's2' } });
  await fireEvent.press(t.getByLabelText('New session'));
  expect(router.push).toHaveBeenCalledWith('/new');
  // the top row is the design's: gear + New session only (Saved Prompts sits beside the filters)
  expect(t.queryByTestId('prompts-button')).toBeNull();
  await fireEvent.press(t.getByLabelText('Saved prompts'));
  expect(router.push).toHaveBeenCalledWith('/claude/prompts');
  await fireEvent.press(t.getByLabelText('Settings'));
  expect(router.push).toHaveBeenCalledWith('/settings');
});

test('loading skeleton first, then rows', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const base = createClaudeMocks();
  const t = await renderScreen({ ...base, 'GET /api/claude/sessions': async (req) => (await gate, base['GET /api/claude/sessions'](req)) });
  expect(t.getByTestId('skeleton')).toBeTruthy();
  await act(async () => release());
  expect(await t.findByText('portfolio-site')).toBeTruthy();
  expect(t.queryByTestId('skeleton')).toBeNull();
});

test('empty: "No sessions yet" with a New Session action', async () => {
  const t = await renderScreen(createClaudeMocks({ sessions: [], permissions: [] }));
  expect(await t.findByText('No sessions yet')).toBeTruthy();
  await fireEvent.press(t.getByText('New Session'));
  expect(router.push).toHaveBeenCalledWith('/new');
  await waitFor(() => expect(t.control.set).toHaveBeenCalled());
  expect(t.control.value).toBeNull();
});

test('error → message + Try again, which reloads', async () => {
  let fail = true;
  const base = createClaudeMocks();
  const t = await renderScreen({
    ...base,
    'GET /api/claude/sessions': (req) => {
      if (fail) throw new ApiError(0, 'network', 'Network request failed');
      return base['GET /api/claude/sessions'](req);
    },
  });
  expect(await t.findByText('Couldn’t load sessions')).toBeTruthy();
  expect(t.getByText('Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.')).toBeTruthy();
  fail = false;
  await fireEvent.press(t.getByTestId('retry-button'));
  expect(await t.findByText('portfolio-site')).toBeTruthy();
});

describe('live updates', () => {
  test('claude.session.status moves the row up with the new dot; started adds a row on top', async () => {
    const t = await renderScreen();
    await t.findByText('notes-app');
    await act(async () => t.events.emit('claude.session.status', { id: 's4', status: 'running' }));
    await waitFor(() => expect(t.getByTestId('session-row-s4').props.accessibilityLabel).toMatch(/^notes-app, Running, now/));
    await waitFor(() => expect(t.control.value).toBe('2 running'));

    const started: SessionSummary & { startedAt: string } = {
      id: 'new1',
      cwd: 'D:\\Projects\\blog',
      project: 'blog-v2',
      title: 'Fix the RSS feed',
      lastMessage: '',
      updatedAt: new Date().toISOString(),
      status: 'running',
      startedAt: new Date().toISOString(),
    };
    await act(async () => t.events.emit('claude.session.started', started));
    expect(await t.findByText('blog-v2')).toBeTruthy();
    expect(t.getByTestId('session-row-new1').props.accessibilityLabel).toContain('Fix the RSS feed');
  });

  test('claude.message updates the summary line', async () => {
    const t = await renderScreen();
    await t.findByText('portfolio-site');
    const at = new Date(Date.now() + 1000).toISOString();
    await act(async () => t.events.emit('claude.message', { sessionId: 's1', message: { id: 'm1', role: 'assistant', text: 'Added an email check', at } }));
    expect(await t.findByText('Added an email check')).toBeTruthy();
    // malformed payloads are ignored
    await act(async () => t.events.emit('claude.message', { sessionId: 's1', message: null }));
    expect(t.getByText('Added an email check')).toBeTruthy();
  });

  test('permission requested → amber "Needs you" line and count; resolved → back to normal', async () => {
    const t = await renderScreen(createClaudeMocks({ permissions: [] }));
    await t.findByText('pc-remote');
    const p = { ...samplePermissions()[0], id: 'p2', sessionId: 's3', toolName: 'Edit', toolInput: 'src\\server.ts' };
    await act(async () => t.events.emit('claude.permission.requested', p));
    expect(await t.findByText('Needs you – wants to edit server.ts')).toBeTruthy();
    expect(t.getByRole('tab', { name: 'Needs you, 2' })).toBeTruthy();
    await act(async () => t.events.emit('claude.permission.resolved', { id: 'p2', sessionId: 's3', toolName: 'Edit', decision: 'allow', always: false, by: 'phone', resolvedAt: new Date().toISOString() }));
    await waitFor(() => expect(t.queryByText('Needs you – wants to edit server.ts')).toBeNull());
    expect(t.getByText('All 1,202 tests pass')).toBeTruthy();
  });

  test('an event about a session that is not loaded refetches the list; finished refetches too', async () => {
    const get = jest.fn(createClaudeMocks()['GET /api/claude/sessions']);
    const t = await renderScreen({ ...createClaudeMocks(), 'GET /api/claude/sessions': get });
    await t.findByText('portfolio-site');
    const calls = get.mock.calls.length;
    await act(async () => t.events.emit('claude.session.status', { id: 'unknown', status: 'running' }));
    await waitFor(() => expect(get.mock.calls.length).toBe(calls + 1));
    await act(async () => t.events.emit('claude.session.finished', { id: 's1', result: 'ok', durationMs: 5, isError: false }));
    await waitFor(() => expect(get.mock.calls.length).toBe(calls + 2));
  });

  test('a stream of events for a session that is not loaded joins one refetch instead of restarting it', async () => {
    const base = createClaudeMocks();
    let gate: Promise<void> | null = null;
    let release: () => void = () => undefined;
    const get = jest.fn(async (req: MockRequest) => {
      if (gate) await gate;
      return base['GET /api/claude/sessions'](req);
    });
    const t = await renderScreen({ ...base, 'GET /api/claude/sessions': get });
    await t.findByText('portfolio-site');
    const calls = get.mock.calls.length;
    gate = new Promise<void>((r) => (release = r));
    const at = new Date().toISOString();
    await act(async () => t.events.emit('claude.session.status', { id: 'old', status: 'running' }));
    for (let i = 0; i < 5; i++) {
      await act(async () => t.events.emit('claude.message', { sessionId: 'old', message: { id: `m${i}`, role: 'assistant', text: `step ${i}`, at } }));
    }
    // one refetch is running; the messages joined it instead of cancelling it and starting over
    expect(get.mock.calls.length).toBe(calls + 1);
    gate = null;
    await act(async () => release());
    await waitFor(() => expect(t.queryClient.isFetching({ queryKey: ['claude', 'sessions'] })).toBe(0));
    expect(get.mock.calls.length).toBe(calls + 1);
  });
});

test('pull to refresh reloads sessions and permissions', async () => {
  const sessions = jest.fn(createClaudeMocks()['GET /api/claude/sessions']);
  const perms = jest.fn(createClaudeMocks()['GET /api/claude/permissions']);
  const t = await renderScreen({ ...createClaudeMocks(), 'GET /api/claude/sessions': sessions, 'GET /api/claude/permissions': perms });
  await t.findByText('portfolio-site');
  const refresh = scrollView(t).props.refreshControl;
  expect(refresh.props.refreshing).toBe(false);
  await act(async () => refresh.props.onRefresh());
  expect(sessions).toHaveBeenCalledTimes(2);
  expect(perms).toHaveBeenCalledTimes(2);
});

test('infinite scroll loads the next page with the cursor', async () => {
  const many: SessionSummary[] = Array.from({ length: 45 }, (_, i) => ({
    id: `x${i}`,
    cwd: null,
    project: `project-${i}`,
    title: `Task ${i}`,
    lastMessage: `Message ${i}`,
    updatedAt: new Date(Date.now() - i * 60_000).toISOString(),
    status: 'idle',
  }));
  const get = jest.fn(createClaudeMocks({ sessions: many })['GET /api/claude/sessions']);
  const t = await renderScreen({ ...createClaudeMocks({ sessions: many, permissions: [] }), 'GET /api/claude/sessions': get });
  await t.findByText('project-0');
  const list = scrollView(t);
  await act(async () => list.props.onEndReached({ distanceFromEnd: 0 }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  const firstPage = (t.queryClient.getQueryData(['claude', 'sessions']) as { pages: { nextCursor: string | null }[] }).pages[0];
  expect(firstPage.nextCursor).toEqual(expect.any(String));
  expect(get.mock.calls[1][0].query).toMatchObject({ cursor: firstPage.nextCursor, limit: '30' });
  await waitFor(() => expect((t.queryClient.getQueryData(['claude', 'sessions']) as { pages: unknown[] }).pages).toHaveLength(2));
  // no more pages after the last one
  await act(async () => scrollView(t).props.onEndReached({ distanceFromEnd: 0 }));
  expect(get).toHaveBeenCalledTimes(2);
});
