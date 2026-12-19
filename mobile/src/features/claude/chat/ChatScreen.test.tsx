/**
 * Chat view: header + status, history, tool rows, send (optimistic → confirmed / failed → retry, resume under a new
 * id), stop, live events, older pages, loading / empty / error / not-found states.
 * Side effects mocked: expo-router, haptics; toasts spied.
 */
import { useQueryClient } from '@tanstack/react-query';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { useState } from 'react';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers, MockRequest } from '@/shared/mock';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { createClaudeMocks, samplePermissions, sampleSessions } from '../mocks';
import type { SessionMessage } from '../types';
import { ChatScreen } from './ChatScreen';
import { getPending, resetOutbox } from './outbox';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) } }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

afterEach(() => jest.restoreAllMocks());
afterEach(() => jest.clearAllMocks());
// Pending messages and drafts outlive the screen (outbox.ts): start every test empty.
afterEach(() => resetOutbox());

/** Mock handlers that record every request (method + path + body) and allow overrides. */
function recorded(overrides: MockHandlers = {}, base: MockHandlers = createClaudeMocks()) {
  const calls: MockRequest[] = [];
  const handlers: MockHandlers = {};
  for (const [key, fn] of Object.entries({ ...base, ...overrides })) {
    handlers[key] = (req) => {
      calls.push(req);
      return fn(req);
    };
  }
  return { handlers, calls };
}

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
function scrollView(t: { container: unknown }): Node {
  const stack: (Node | string)[] = [t.container as Node];
  while (stack.length) {
    const n = stack.shift()!;
    if (typeof n === 'string') continue;
    if (n.type === 'RCTScrollView' && typeof n.props.onEndReached === 'function') return n;
    stack.push(...n.children);
  }
  throw new Error('list not found');
}

const render = (id: string, mocks: MockHandlers = createClaudeMocks()) => renderWithApp(<ChatScreen id={id} />, { mocks });

describe('rendering', () => {
  test('invoice-tool like the design: title, amber "Needs you", bubble, prose, collapsed tool rows', async () => {
    const t = await render('s2');
    expect(await t.findByText('Add tax rounding and run the tests')).toBeTruthy();
    expect(t.getByTestId('chat-title').props.children).toBe('invoice-tool');
    expect(t.getByTestId('chat-status').props.children).toBe('Needs you');
    expect(t.getByText('I updated the rounding in invoice.ts and the build passes. One command needs your OK.')).toBeTruthy();
    expect(t.getByText('Edited invoice.ts')).toBeTruthy();
    expect(t.getByText('Ran the build · passed')).toBeTruthy();
    expect(t.queryByTestId('tool-detail-s2-m3')).toBeNull();
    // waiting for you, not working: no spinner row; stop is available
    expect(t.queryByTestId('chat-working')).toBeNull();
    expect(t.getByTestId('chat-stop').props.accessibilityState.disabled).toBe(false);
  });

  test('a tool row expands to its full input and collapses again', async () => {
    const t = await render('s2');
    await fireEvent.press(await t.findByTestId('tool-row-s2-m3'));
    expect(t.getByTestId('tool-detail-s2-m3')).toBeTruthy();
    expect(t.getByText('D:\\Projects\\invoice-tool\\src\\invoice.ts')).toBeTruthy();
    expect(t.getByTestId('tool-row-s2-m3').props.accessibilityState.expanded).toBe(true);
    await fireEvent.press(t.getByTestId('tool-row-s2-m3'));
    expect(t.queryByTestId('tool-detail-s2-m3')).toBeNull();
  });

  test('running session: green "Running" and the working row; Markdown code blocks render', async () => {
    const t = await render('s1');
    expect(await t.findByTestId('chat-working')).toBeTruthy();
    expect(t.getByTestId('chat-status').props.children).toBe('Running');
    await t.unmount();
    const done = await render('s3');
    expect(await done.findByText(/Test Files 96 passed/)).toBeTruthy();
    expect(done.getByText('npm run typecheck')).toBeTruthy();
    expect(done.getByText('Session ended')).toBeTruthy();
    // finished session: no ghost Stop button, just an empty slot that keeps the title centred
    expect(done.queryByTestId('chat-stop')).toBeNull();
    expect(done.getByTestId('chat-stop-slot')).toBeTruthy();
  });

  test('header starts from the Sessions list cache (no empty title while the session loads)', async () => {
    const slow = { ...createClaudeMocks(), 'GET /api/claude/sessions/:id': () => new Promise(() => undefined) };
    function Seeded() {
      const qc = useQueryClient();
      useState(() => qc.setQueryData(['claude', 'sessions'], { pages: [{ items: sampleSessions(), nextCursor: null }], pageParams: [null] }));
      return <ChatScreen id="s3" />;
    }
    const t = await renderWithApp(<Seeded />, { mocks: slow });
    expect(t.getByTestId('chat-title').props.children).toBe('pc-remote');
    expect(t.getByTestId('chat-status').props.children).toBe('Done');
    await t.unmount();
    // nothing cached → no title until the PC answers
    const u = await renderWithApp(<ChatScreen id="s3" />, { mocks: slow });
    expect(u.getByTestId('chat-title').props.children).toBe('');
  });
});

describe('states', () => {
  test('loading skeleton, then empty state for a session without messages', async () => {
    // The messages answer only when the test says so — the skeleton is checked while it is really loading.
    let answer!: (v: unknown) => void;
    const t = await render('s4', { ...createClaudeMocks({ messages: { s4: [] } }), 'GET /api/claude/sessions/:id/messages': () => new Promise((r) => (answer = r)) });
    expect(t.getByTestId('chat-loading')).toBeTruthy();
    await act(async () => answer({ items: [], nextCursor: null }));
    expect(await t.findByTestId('chat-empty')).toBeTruthy();
    expect(t.getByTestId('composer')).toBeTruthy();
  });

  test('error with retry', async () => {
    let fail = true;
    const mocks = createClaudeMocks();
    const t = await render('s2', {
      ...mocks,
      'GET /api/claude/sessions/:id/messages': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return mocks['GET /api/claude/sessions/:id/messages'](req);
      },
    });
    expect(await t.findByText('Couldn’t load the chat')).toBeTruthy();
    expect(t.getByText(/Can’t reach LAPTOP/)).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByTestId('retry-button'));
    expect(await t.findByText('Add tax rounding and run the tests')).toBeTruthy();
  });

  test('unknown session → "Session not found", no composer, back to Sessions', async () => {
    const t = await render('nope');
    expect(await t.findByTestId('chat-not-found')).toBeTruthy();
    expect(t.queryByTestId('composer')).toBeNull();
    expect(t.getByTestId('chat-title').props.children).toBe('Chat');
    expect(t.queryByTestId('chat-stop')).toBeNull();
    expect(t.queryByTestId('chat-stop-slot')).toBeNull();
    await fireEvent.press(t.getByText('Back to Sessions'));
    expect(router.replace).toHaveBeenCalledWith('/claude');
  });

  test('back: pops when there is history, else goes to the Claude tab', async () => {
    const t = await render('s2');
    await fireEvent.press(t.getByTestId('chat-back'));
    expect(router.back).toHaveBeenCalled();
    (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
    await fireEvent.press(t.getByTestId('chat-back'));
    expect(router.replace).toHaveBeenCalledWith('/claude');
  });
});

describe('sending', () => {
  test('send: bubble at once, POST {text}, confirmed message stays exactly once, field cleared', async () => {
    const { handlers, calls } = recorded();
    const t = await render('s3', handlers);
    await t.findByText('Session ended');
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(t.getByTestId('composer-input'), '  Now run the typecheck  ');
    expect(t.getByTestId('composer-send').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(t.getByTestId('composer-send'));
    expect(t.getByTestId('composer-input').props.value).toBe('');
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/api/claude/sessions/s3/messages')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ text: 'Now run the typecheck' });
    await waitFor(() => expect(t.queryByTestId(/^pending-/)).toBeNull());
    expect(t.getAllByText('Now run the typecheck')).toHaveLength(1);
    // the PC said "running": header + working row follow
    expect(t.getByTestId('chat-status').props.children).toBe('Running');
    expect(t.getByTestId('chat-working')).toBeTruthy();
  });

  test('the PC echo arriving before the POST answer never shows the message twice', async () => {
    let answer!: (v: unknown) => void;
    const t = await render('s3', { ...createClaudeMocks(), 'POST /api/claude/sessions/:id/messages': () => new Promise((r) => (answer = r)) });
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Hello');
    await fireEvent.press(t.getByTestId('composer-send'));
    expect(t.getByTestId(/^pending-/)).toBeTruthy();
    const echo: SessionMessage = { id: 'srv-1', role: 'user', text: 'Hello', at: new Date().toISOString() };
    await act(() => t.events.emit('claude.message', { sessionId: 's3', message: echo }));
    expect(t.queryByTestId(/^pending-/)).toBeNull();
    expect(t.getAllByText('Hello')).toHaveLength(1);
    await act(async () => answer({ sessionId: 's3', messageId: 'srv-1', resumed: false, status: 'running' }));
    expect(t.getAllByText('Hello')).toHaveLength(1);
  });

  test('a failed send stays as "Not sent · Tap to try again" and retries', async () => {
    let fail = true;
    const mocks = createClaudeMocks();
    const t = await render('s3', {
      ...mocks,
      'POST /api/claude/sessions/:id/messages': (req) => {
        if (fail) throw new ApiError(502, 'start_failed', 'Claude could not be started');
        return mocks['POST /api/claude/sessions/:id/messages'](req);
      },
    });
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Try this');
    await fireEvent.press(t.getByTestId('composer-send'));
    expect(await t.findByText('Not sent · Tap to try again')).toBeTruthy();
    expect(t.getByLabelText(/Try this\. Not sent\. Claude could not be started/)).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByText('Not sent · Tap to try again'));
    await waitFor(() => expect(t.queryByText('Not sent · Tap to try again')).toBeNull());
    await waitFor(() => expect(t.queryByTestId(/^pending-/)).toBeNull());
    expect(t.getAllByText('Try this')).toHaveLength(1);
  });

  test('client timeout: the PC took it after all → retry checks the transcript and never sends it twice', async () => {
    const mocks = createClaudeMocks();
    let posts = 0;
    const t = await render('s3', {
      ...mocks,
      'POST /api/claude/sessions/:id/messages': async (req) => {
        posts += 1;
        await mocks['POST /api/claude/sessions/:id/messages'](req); // the PC queues it…
        throw new ApiError(0, 'timeout', 'The PC took too long to answer.'); // …but the phone stopped waiting
      },
    });
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Slow resume');
    await fireEvent.press(t.getByTestId('composer-send'));
    expect(await t.findByText('Not sent · Tap to try again')).toBeTruthy();
    // not "can't reach": the PC is on and was working on it
    expect(t.getByLabelText(/took too long to answer/)).toBeTruthy();
    await fireEvent.press(t.getByText('Not sent · Tap to try again'));
    await waitFor(() => expect(t.queryByTestId(/^pending-/)).toBeNull());
    expect(posts).toBe(1);
    expect(t.getAllByText('Slow resume')).toHaveLength(1);
  });

  test('client timeout: the PC’s echo clears the failed bubble (no duplicate on screen)', async () => {
    const t = await render('s3', {
      ...createClaudeMocks(),
      'POST /api/claude/sessions/:id/messages': () => {
        throw new ApiError(0, 'timeout', 'The PC took too long to answer.');
      },
    });
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Hello later');
    await fireEvent.press(t.getByTestId('composer-send'));
    expect(await t.findByText('Not sent · Tap to try again')).toBeTruthy();
    const echo: SessionMessage = { id: 'srv-9', role: 'user', text: 'Hello later', at: new Date().toISOString() };
    await act(() => t.events.emit('claude.message', { sessionId: 's3', message: echo }));
    expect(t.queryByTestId(/^pending-/)).toBeNull();
    expect(t.getAllByText('Hello later')).toHaveLength(1);
  });

  test('a network failure (not a timeout) still retries by sending again', async () => {
    let fail = true;
    let posts = 0;
    const mocks = createClaudeMocks();
    const t = await render('s3', {
      ...mocks,
      'POST /api/claude/sessions/:id/messages': (req) => {
        posts += 1;
        if (fail) throw new ApiError(0, 'network', 'Can’t reach the PC.');
        return mocks['POST /api/claude/sessions/:id/messages'](req);
      },
    });
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Offline note');
    await fireEvent.press(t.getByTestId('composer-send'));
    expect(await t.findByText('Not sent · Tap to try again')).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByText('Not sent · Tap to try again'));
    await waitFor(() => expect(t.queryByTestId(/^pending-/)).toBeNull());
    expect(posts).toBe(2);
  });

  test('leaving the chat while a send is going: the failure is toasted and the failed bubble is there on return', async () => {
    const error = jest.spyOn(toast, 'error');
    let fail!: (e: unknown) => void;
    const mocks = { ...createClaudeMocks(), 'POST /api/claude/sessions/:id/messages': () => new Promise((_, reject) => (fail = reject)) };
    const t = await render('s3', mocks);
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Deploy the invoice fix please');
    await fireEvent.press(t.getByTestId('composer-send'));
    await t.unmount(); // back to Sessions
    await act(async () => fail(new ApiError(0, 'network', 'Can’t reach the PC.')));
    expect(error).toHaveBeenCalledWith('Message not sent', expect.stringContaining('“Deploy the invoice fix please”'));
    expect(getPending('s3')).toEqual([expect.objectContaining({ state: 'failed', text: 'Deploy the invoice fix please' })]);
    expect(router.replace).not.toHaveBeenCalled();
    const again = await render('s3', createClaudeMocks());
    expect(await again.findByText('Not sent · Tap to try again')).toBeTruthy();
    await fireEvent.press(again.getByText('Not sent · Tap to try again'));
    await waitFor(() => expect(again.queryByTestId(/^pending-/)).toBeNull());
    expect(getPending('s3')).toEqual([]);
  });

  test('a timeout after leaving says it may not have reached the PC', async () => {
    const error = jest.spyOn(toast, 'error');
    let fail!: (e: unknown) => void;
    const t = await render('s3', { ...createClaudeMocks(), 'POST /api/claude/sessions/:id/messages': () => new Promise((_, reject) => (fail = reject)) });
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Slow one');
    await fireEvent.press(t.getByTestId('composer-send'));
    await t.unmount();
    await act(async () => fail(new ApiError(0, 'timeout', 'The PC took too long to answer.')));
    expect(error).toHaveBeenCalledWith('Message may not have reached the PC', expect.stringContaining('“Slow one”'));
  });

  test('a typed draft survives leaving the chat (per session)', async () => {
    const t = await render('s3');
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Half a thought');
    await t.unmount();
    const again = await render('s3');
    await again.findByText('Session ended');
    expect(again.getByTestId('composer-input').props.value).toBe('Half a thought');
    await again.unmount();
    const other = await render('s4');
    expect(other.getByTestId('composer-input').props.value).toBe('');
  });

  test('a resume that comes back under a new id follows it', async () => {
    const t = await render('s3', { ...createClaudeMocks(), 'POST /api/claude/sessions/:id/messages': () => ({ sessionId: 'new-id', messageId: 'm', resumed: true, status: 'running' }) });
    await t.findByText('Session ended');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'Continue');
    await fireEvent.press(t.getByTestId('composer-send'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'new-id' } }));
  });
});

describe('stop', () => {
  test('stop → POST …/stop, status "Stopped", Stop button goes away', async () => {
    const { handlers, calls } = recorded();
    const t = await render('s1', handlers);
    await t.findByTestId('chat-working');
    await fireEvent.press(t.getByTestId('chat-stop'));
    await waitFor(() => expect(t.getByTestId('chat-status').props.children).toBe('Stopped'));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/claude/sessions/s1/stop')).toBe(true);
    expect(t.queryByTestId('chat-stop')).toBeNull();
    expect(t.queryByTestId('chat-working')).toBeNull();
  });

  test('not running anymore → info toast and a header refresh; other errors → error toast', async () => {
    const info = jest.spyOn(toast, 'info').mockImplementation(() => 0);
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 0);
    const mocks = createClaudeMocks();
    let code = 'not_running';
    const t = await render('s1', {
      ...mocks,
      'POST /api/claude/sessions/:id/stop': () => {
        throw code === 'not_running' ? new ApiError(409, 'not_running', 'This session is not running') : new ApiError(0, 'network', 'x');
      },
    });
    await t.findByTestId('chat-working');
    await fireEvent.press(t.getByTestId('chat-stop'));
    await waitFor(() => expect(info).toHaveBeenCalledWith('Claude isn’t running', 'There was nothing to stop.'));
    code = 'network';
    await fireEvent.press(t.getByTestId('chat-stop'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t stop Claude', expect.stringContaining('Can’t reach LAPTOP')));
  });
});

describe('live events', () => {
  test('claude.message for this session is appended (others ignored); duplicates ignored', async () => {
    const t = await render('s2');
    await t.findByText('Edited invoice.ts');
    const m: SessionMessage = { id: 'live-1', role: 'assistant', text: 'Tests pass now.', at: new Date().toISOString() };
    await act(() => t.events.emit('claude.message', { sessionId: 's2', message: m }));
    await act(() => t.events.emit('claude.message', { sessionId: 's2', message: m }));
    await act(() => t.events.emit('claude.message', { sessionId: 's1', message: { ...m, id: 'x', text: 'Other session' } }));
    await act(() => t.events.emit('claude.message', { sessionId: 's2', message: { id: 'bad' } }));
    await waitFor(() => expect(t.getAllByText('Tests pass now.')).toHaveLength(1));
    expect(t.queryByText('Other session')).toBeNull();
  });

  test('a claude.message that comes while the first load is running is not lost (the response predates it)', async () => {
    const base = createClaudeMocks();
    let answer!: () => void;
    const t = await render('s2', {
      ...base,
      // The PC builds the page now, but it reaches the phone only later — after the live event.
      'GET /api/claude/sessions/:id/messages': (req) => {
        const page = base['GET /api/claude/sessions/:id/messages'](req);
        return new Promise((r) => (answer = () => r(page)));
      },
    });
    await waitFor(() => expect(answer).toBeDefined());
    const m: SessionMessage = { id: 'live-early', role: 'assistant', text: 'Started on the tax rounding.', at: new Date().toISOString() };
    await act(() => t.events.emit('claude.message', { sessionId: 's2', message: m }));
    await act(async () => answer());
    expect(await t.findByText('Started on the tax rounding.')).toBeTruthy();
    expect(t.getByText('Edited invoice.ts')).toBeTruthy();
    expect(t.getAllByText('Started on the tax rounding.')).toHaveLength(1);
  });

  test('a claude.message during a refetch survives the refetch; a finished turn reloads the conversation', async () => {
    const base = createClaudeMocks();
    let hold = false;
    let answer: (() => void) | undefined;
    const { handlers, calls } = recorded({
      'GET /api/claude/sessions/:id/messages': (req) => {
        const page = base['GET /api/claude/sessions/:id/messages'](req);
        if (!hold) return page;
        return new Promise((r) => (answer = () => r(page)));
      },
    }, base);
    const t = await render('s2', handlers);
    await t.findByText('Edited invoice.ts');
    hold = true;
    await act(async () => {
      void t.queryClient.refetchQueries({ queryKey: ['claude', 'messages', 's2'] });
    });
    await waitFor(() => expect(answer).toBeDefined());
    const m: SessionMessage = { id: 'live-mid', role: 'assistant', text: 'Rounding fixed.', at: new Date().toISOString() };
    await act(() => t.events.emit('claude.message', { sessionId: 's2', message: m }));
    await act(async () => answer!());
    await waitFor(() => expect(t.getAllByText('Rounding fixed.')).toHaveLength(1));
    hold = false;
    const before = calls.filter((c) => c.path === '/api/claude/sessions/s2/messages').length;
    await act(() => t.events.emit('claude.session.finished', { id: 's2', turnId: 't1', result: 'done', durationMs: 1, isError: false }));
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/claude/sessions/s2/messages').length).toBe(before + 1));
  });

  test('status events update the header; a resolved question drops "Needs you"', async () => {
    let open = samplePermissions();
    const t = await render('s2', { ...createClaudeMocks(), 'GET /api/claude/permissions': () => ({ items: [...open], nextCursor: null }) });
    await t.findByText('Edited invoice.ts');
    await waitFor(() => expect(t.getByTestId('chat-title').props.children).toBe('invoice-tool'));
    expect(t.getByTestId('chat-status').props.children).toBe('Needs you');
    const p = open[0];
    open = []; // answered on the PC: a refetch no longer returns it
    await act(() => t.events.emit('claude.permission.resolved', { id: p.id, sessionId: 's2', toolName: 'Bash', decision: 'allow', always: false, by: 'phone', resolvedAt: '' }));
    await act(() => t.events.emit('claude.session.status', { id: 's2', status: 'running' }));
    await waitFor(() => expect(t.getByTestId('chat-status').props.children).toBe('Running'));
    await act(() => t.events.emit('claude.permission.requested', { ...p, id: 'p2' }));
    await waitFor(() => expect(t.getByTestId('chat-status').props.children).toBe('Needs you'));
    await act(() => t.events.emit('claude.session.status', { id: 'other', status: 'error' }));
    expect(t.getByTestId('chat-status').props.children).toBe('Needs you');
  });

  test('a failed turn shows an error toast; a stopped one does not', async () => {
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 0);
    const t = await render('s1');
    await t.findByTestId('chat-working');
    await act(() => t.events.emit('claude.session.finished', { id: 's1', turnId: 't1', result: 'Stopped: too many turns', durationMs: 1, isError: true }));
    expect(error).toHaveBeenCalledWith('Claude stopped with an error', 'Stopped: too many turns');
    error.mockClear();
    await act(() => t.events.emit('claude.session.finished', { id: 's1', turnId: 't2', result: '', durationMs: 1, isError: true, stopped: true }));
    await act(() => t.events.emit('claude.session.finished', { id: 's9', turnId: 't3', result: 'x', durationMs: 1, isError: true }));
    expect(error).not.toHaveBeenCalled();
  });
});

describe('older messages', () => {
  test('scrolling up loads the page before the oldest message', async () => {
    const at = (i: number) => new Date(Date.parse('2026-12-18T10:00:00Z') + i * 1000).toISOString();
    const long: SessionMessage[] = Array.from({ length: 70 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', text: `Message ${i}`, at: at(i) }));
    const { handlers, calls } = recorded({}, createClaudeMocks({ messages: { s4: long } }));
    const t = await render('s4', handlers);
    await t.findByText('Message 69');
    const first = calls.filter((c) => c.path === '/api/claude/sessions/s4/messages');
    expect(first[0].query).toMatchObject({ limit: '50' });
    expect(first[0].query.before).toBeUndefined();
    await act(async () => scrollView(t).props.onEndReached());
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/claude/sessions/s4/messages')).toHaveLength(2));
    expect(calls.filter((c) => c.path === '/api/claude/sessions/s4/messages')[1].query.before).toBe('m20');
    // no more pages → no further requests
    await act(async () => scrollView(t).props.onEndReached());
    expect(calls.filter((c) => c.path === '/api/claude/sessions/s4/messages')).toHaveLength(2);
  });
});
