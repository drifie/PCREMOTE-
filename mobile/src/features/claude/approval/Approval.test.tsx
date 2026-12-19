/**
 * Approve / deny in the chat: the composer becomes the approval panel while the session has an open question;
 * Allow / Deny / Always allow post the answer, haptics, errors (gone → info, network → error + stays), live
 * questions arriving / resolving, several questions in a row, and the panel's wording.
 * Side effects mocked: expo-router, haptics; toasts spied.
 */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as Haptics from 'expo-haptics';
import { AccessibilityInfo, Keyboard } from 'react-native';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers, MockRequest } from '@/shared/mock';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { ChatScreen } from '../chat/ChatScreen';
import { createClaudeMocks, samplePermissions } from '../mocks';
import type { PendingPermission } from '../types';
import { resetOutbox } from '@/features/claude/chat/outbox';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) } }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

// Pending messages and drafts outlive the chat screen (outbox.ts): start every test empty.
afterEach(() => resetOutbox());
afterEach(() => jest.restoreAllMocks());
afterEach(() => jest.clearAllMocks());

const notify = Haptics.notificationAsync as jest.Mock;
const impact = Haptics.impactAsync as jest.Mock;

function recorded(overrides: MockHandlers = {}, base: MockHandlers = createClaudeMocks()) {
  const calls: MockRequest[] = [];
  const handlers: MockHandlers = {};
  for (const [key, fn] of Object.entries({ ...base, ...overrides })) {
    handlers[key] = (req) => {
      calls.push(req);
      return fn(req);
    };
  }
  const answers = () => calls.filter((c) => c.method === 'POST' && c.path.startsWith('/api/claude/permissions/'));
  return { handlers, calls, answers };
}

const render = (id: string, mocks: MockHandlers = createClaudeMocks()) => renderWithApp(<ChatScreen id={id} />, { mocks });
const question = samplePermissions()[0];

describe('the panel', () => {
  test('replaces the composer like the design: amber dot, question, mono command, Deny / Allow, Always allow', async () => {
    const t = await render('s2');
    expect(await t.findByTestId('approval-panel')).toBeTruthy();
    expect(t.queryByTestId('composer')).toBeNull();
    expect(t.getByTestId('approval-title').props.children).toBe('Allow this command?');
    expect(t.getByText('npm test')).toBeTruthy();
    expect(t.getByTestId('approval-detail').props.accessibilityLabel).toBe('Bash: npm test');
    expect(t.getByText('Deny')).toBeTruthy();
    expect(t.getByText('Allow')).toBeTruthy();
    expect(t.getByText('Always allow npm test')).toBeTruthy();
    expect(t.queryByTestId('approval-more')).toBeNull();
    expect(t.getByTestId('chat-status').props.children).toBe('Needs you');
  });

  test('no "Always allow" when Claude Code offers no rule; the reason is shown when given', async () => {
    const p: PendingPermission = { ...question, toolName: 'Write', toolInput: 'C:\\prod.env', canAlways: false, reason: 'Path is outside the allowed folders' };
    const t = await render('s2', createClaudeMocks({ permissions: [p] }));
    expect(await t.findByText('Allow writing this file?')).toBeTruthy();
    expect(t.getByText('C:\\prod.env')).toBeTruthy();
    expect(t.getByTestId('approval-reason').props.children).toBe('Path is outside the allowed folders');
    expect(t.queryByTestId('approval-always')).toBeNull();
  });

  test('a long multi-line command shows in full (from `input`, not the cut one-line toolInput), in a scrolling box', async () => {
    const command = ['cd D:\\Projects\\invoice-tool', `npm test -- ${'--flag '.repeat(50)}`.trimEnd(), 'rm -rf build'].join('\n');
    const p: PendingPermission = { ...question, input: { command }, toolInput: `${command.replace(/\s+/g, ' ').slice(0, 299)}…` };
    const t = await render('s2', createClaudeMocks({ permissions: [p] }));
    expect(await t.findByText(command)).toBeTruthy();
    expect(t.getByTestId('approval-detail').props.accessibilityLabel).toBe(`Bash: ${command}`);
    expect(t.getByTestId('approval-detail-scroll').props.showsVerticalScrollIndicator).toBe(true);
  });

  test('the question didn’t load while Claude waits → "Couldn’t load the question · Try again" instead of the composer', async () => {
    let fail = true;
    const base = createClaudeMocks();
    const t = await render('s2', {
      ...base,
      'GET /api/claude/permissions': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return base['GET /api/claude/permissions'](req);
      },
    });
    expect(await t.findByTestId('approval-load-error')).toBeTruthy();
    expect(t.queryByTestId('composer')).toBeNull();
    expect(t.getByTestId('chat-status').props.children).toBe('Needs you');
    fail = false;
    await fireEvent.press(t.getByTestId('approval-load-retry'));
    expect(await t.findByTestId('approval-panel')).toBeTruthy();
    expect(t.queryByTestId('approval-load-error')).toBeNull();
  });

  test('other sessions’ questions don’t show here', async () => {
    const t = await render('s4', createClaudeMocks({ permissions: [question] }));
    await t.findByText('Added a dark mode toggle');
    expect(t.queryByTestId('approval-panel')).toBeNull();
    expect(t.getByTestId('composer')).toBeTruthy();
  });
});

describe('answering', () => {
  test('Allow → POST { decision: allow }, success haptic, the composer comes back, status Running', async () => {
    const { handlers, answers } = recorded();
    const t = await render('s2', handlers);
    await fireEvent.press(await t.findByTestId('approval-allow'));
    await waitFor(() => expect(t.getByTestId('composer')).toBeTruthy());
    expect(answers()).toHaveLength(1);
    expect(answers()[0].path).toBe(`/api/claude/permissions/${question.id}`);
    expect(answers()[0].body).toEqual({ decision: 'allow' });
    expect(notify).toHaveBeenCalledWith('success');
    expect(t.queryByTestId('approval-panel')).toBeNull();
    await waitFor(() => expect(t.getByTestId('chat-status').props.children).toBe('Running'));
  });

  test('Deny → POST { decision: deny } with a firm tap (no success haptic)', async () => {
    const { handlers, answers } = recorded();
    const t = await render('s2', handlers);
    await fireEvent.press(await t.findByTestId('approval-deny'));
    await waitFor(() => expect(t.queryByTestId('approval-panel')).toBeNull());
    expect(answers()[0].body).toEqual({ decision: 'deny' });
    expect(impact).toHaveBeenCalledWith('medium');
    expect(notify).not.toHaveBeenCalledWith('success');
  });

  test('Always allow → POST { decision: allow, always: true }', async () => {
    const { handlers, answers } = recorded();
    const t = await render('s2', handlers);
    await fireEvent.press(await t.findByTestId('approval-always'));
    await waitFor(() => expect(t.queryByTestId('approval-panel')).toBeNull());
    expect(answers()[0].body).toEqual({ decision: 'allow', always: true });
  });

  test('while an answer is on its way the buttons are disabled and a second tap sends nothing', async () => {
    let release: (() => void) | undefined;
    const base = createClaudeMocks();
    const { handlers, answers } = recorded({
      'POST /api/claude/permissions/:id': (req) => new Promise((ok) => (release = () => ok(base['POST /api/claude/permissions/:id'](req)))),
    }, base);
    const t = await render('s2', handlers);
    await fireEvent.press(await t.findByTestId('approval-allow'));
    expect(t.getByTestId('approval-deny').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(t.getByTestId('approval-deny'));
    expect(answers()).toHaveLength(1);
    await act(async () => release!());
    await waitFor(() => expect(t.queryByTestId('approval-panel')).toBeNull());
  });

  test('already answered on the PC (404 permission_not_found) → info toast, panel goes away', async () => {
    const info = jest.spyOn(toast, 'info').mockImplementation(() => 0);
    let open = [question];
    const t = await render('s2', {
      ...createClaudeMocks(),
      'GET /api/claude/permissions': () => ({ items: [...open], nextCursor: null }),
      'POST /api/claude/permissions/:id': () => {
        open = [];
        throw new ApiError(404, 'permission_not_found', 'This approval request is no longer waiting');
      },
    });
    await fireEvent.press(await t.findByTestId('approval-allow'));
    await waitFor(() => expect(t.queryByTestId('approval-panel')).toBeNull());
    expect(info).toHaveBeenCalledWith('Already answered', 'That question isn’t waiting any more.');
    expect(notify).not.toHaveBeenCalledWith('error');
  });

  test('PC unreachable → error toast + error haptic; the panel stays and can be tried again', async () => {
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 0);
    let fail = true;
    const base = createClaudeMocks();
    const t = await render('s2', {
      ...base,
      'POST /api/claude/permissions/:id': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return base['POST /api/claude/permissions/:id'](req);
      },
    });
    await fireEvent.press(await t.findByTestId('approval-deny'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t deny it', expect.stringMatching(/Can’t reach LAPTOP/)));
    expect(notify).toHaveBeenCalledWith('error');
    expect(t.getByTestId('approval-panel')).toBeTruthy();
    await waitFor(() => expect(t.getByTestId('approval-allow').props.accessibilityState.disabled).toBe(false));
    fail = false;
    await fireEvent.press(t.getByTestId('approval-allow'));
    await waitFor(() => expect(t.queryByTestId('approval-panel')).toBeNull());
  });

  test('two questions: "1 more", answering the first shows the second with fresh buttons', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const second: PendingPermission = { ...question, id: '6f1d1c52-9a4e-4a8e-9a63-1f0d3b7c2e12', toolName: 'Edit', toolInput: 'D:\\Projects\\invoice-tool\\src\\tax.ts' };
    const t = await render('s2', createClaudeMocks({ permissions: [question, second] }));
    expect(await t.findByTestId('approval-more')).toBeTruthy();
    expect(t.getByText('1 more')).toBeTruthy();
    await fireEvent.press(t.getByTestId('approval-allow'));
    await waitFor(() => expect(t.getByTestId('approval-title').props.children).toBe('Allow this edit?'));
    expect(t.queryByTestId('approval-more')).toBeNull();
    expect(t.getByTestId('approval-allow').props.accessibilityState.disabled).toBe(false);
    expect(t.getByText('Always allow edits')).toBeTruthy();
    // the queued question was already on screen as "1 more": the answer's success tap only, no warning buzz on top,
    // the keyboard is left alone — but VoiceOver hears the next question
    expect(notify).toHaveBeenCalledWith('success');
    expect(notify).not.toHaveBeenCalledWith('warning');
    expect(dismiss).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/^Allow this edit\? /));
  });
});

describe('live', () => {
  test('a question arriving puts the keyboard away, nudges, and swaps in the panel; resolved elsewhere → composer back', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const t = await render('s4', createClaudeMocks({ permissions: [] }));
    await t.findByText('Added a dark mode toggle');
    await fireEvent.changeText(t.getByTestId('composer-input'), 'half typed');
    expect(notify).not.toHaveBeenCalledWith('warning');
    const p: PendingPermission = { ...question, id: '6f1d1c52-9a4e-4a8e-9a63-1f0d3b7c2e99', sessionId: 's4', project: 'notes-app' };
    await act(() => t.events.emit('claude.permission.requested', p));
    expect(await t.findByTestId('approval-panel')).toBeTruthy();
    expect(dismiss).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('warning');
    // VoiceOver hears the question (the panel doesn't take focus)
    expect(announce).toHaveBeenCalledWith('Allow this command? npm test');
    expect(t.getByTestId('chat-status').props.children).toBe('Needs you');
    await act(() => t.events.emit('claude.permission.resolved', { id: p.id, sessionId: 's4', toolName: 'Bash', decision: 'allow', always: false, by: 'phone', resolvedAt: '' }));
    await waitFor(() => expect(t.getByTestId('composer')).toBeTruthy());
    // the draft survived the question
    expect(t.getByTestId('composer-input').props.value).toBe('half typed');
  });

  test('opening a chat that already waits for you does not buzz', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const t = await render('s2');
    await t.findByTestId('approval-panel');
    expect(notify).not.toHaveBeenCalledWith('warning');
    expect(announce).not.toHaveBeenCalled();
  });
});
