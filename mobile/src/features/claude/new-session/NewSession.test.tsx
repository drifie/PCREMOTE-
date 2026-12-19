/**
 * New Session sheet: default + recent folders, Start (POST → chat), errors, saved-prompt and folder hand-offs,
 * close / discard, accessory bar. Side effects mocked: expo-router, haptics, Alert.
 */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Alert, DeviceEventEmitter, Dimensions, LayoutAnimation, StyleSheet } from 'react-native';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers, MockRequest } from '@/shared/mock';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { createClaudeMocks, samplePrompts } from '../mocks';
import { pickPrompt } from '../prompts/picked';
import type { SessionSummary } from '../types';
import { pickFolder } from './handoff';
import { NewSessionScreen } from './NewSessionScreen';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
const mockAllowLeave = jest.fn();
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  usePreventRemove: jest.fn(() => mockAllowLeave),
}));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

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

/** Alert.alert → press the button with this text. */
function answerAlert(text: string) {
  return jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.find((b) => b.text === text)?.onPress?.();
  });
}

const render = (mocks: MockHandlers = createClaudeMocks(), props: { initialCwd?: string; initialPrompt?: string } = {}) =>
  renderWithApp(<NewSessionScreen {...props} />, { mocks });

test('defaults to the most recent folder; chips are the other recent folders; Start waits for a prompt', async () => {
  const t = await render();
  await waitFor(() => expect(t.getByTestId('folder-value').props.children).toBe('D:\\Projects\\portfolio-site'));
  expect(t.getByText('New Session')).toBeTruthy();
  expect(t.getByTestId('folder-chip-invoice-tool')).toBeTruthy();
  expect(t.queryByTestId('folder-chip-portfolio-site')).toBeNull();
  expect(t.getByTestId('new-prompt').props.autoFocus).toBe(true);
  expect(t.getByTestId('start-session').props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(t.getByTestId('new-prompt'), 'Fix the failing date test');
  expect(t.getByTestId('start-session').props.accessibilityState.disabled).toBe(false);
});

test('a chip chooses that folder (and the old one becomes a chip)', async () => {
  const t = await render();
  await fireEvent.press(await t.findByTestId('folder-chip-invoice-tool'));
  expect(t.getByTestId('folder-value').props.children).toBe('D:\\Projects\\invoice-tool');
  expect(t.getByTestId('folder-chip-portfolio-site')).toBeTruthy();
  expect(t.queryByTestId('folder-chip-invoice-tool')).toBeNull();
});

test('route params prefill the folder and the prompt; no sessions → "Choose…" and no chips', async () => {
  const t = await render(createClaudeMocks(), { initialCwd: 'D:\\Projects\\scripts', initialPrompt: 'Check the backup log' });
  expect(t.getByTestId('folder-value').props.children).toBe('D:\\Projects\\scripts');
  expect(t.getByTestId('new-prompt').props.value).toBe('Check the backup log');
  await t.findByTestId('folder-chip-portfolio-site');
  expect(t.getByTestId('folder-value').props.children).toBe('D:\\Projects\\scripts'); // not overridden by "most recent"
  await t.unmount();

  const empty = await render(createClaudeMocks({ sessions: [] as SessionSummary[] }));
  await waitFor(() => expect(empty.getByTestId('folder-value').props.children).toBe('Choose…'));
  expect(empty.queryByTestId('folder-chips')).toBeNull();
  await fireEvent.changeText(empty.getByTestId('new-prompt'), 'go');
  expect(empty.getByTestId('start-session').props.accessibilityState.disabled).toBe(true);
});

test('Start → POST /api/claude/sessions → replaces the sheet with the chat; caches seeded', async () => {
  const { handlers, calls } = recorded();
  const t = await render(handlers, { initialCwd: 'D:\\Projects\\invoice-tool' });
  await fireEvent.changeText(t.getByTestId('new-prompt'), 'Fix the failing date test and explain what caused it.');
  await fireEvent.press(t.getByTestId('start-session'));
  await waitFor(() => expect(router.replace).toHaveBeenCalled());
  const post = calls.find((c) => c.method === 'POST' && c.path === '/api/claude/sessions')!;
  expect(post.body).toEqual({ cwd: 'D:\\Projects\\invoice-tool', prompt: 'Fix the failing date test and explain what caused it.' });
  const id = (router.replace as jest.Mock).mock.calls[0][0].params.id as string;
  expect(router.replace).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id } });
  expect(mockAllowLeave).toHaveBeenCalled(); // the discard guard is lifted before leaving
  expect(t.queryClient.getQueryData<SessionSummary>(['claude', 'session', id])).toMatchObject({ project: 'invoice-tool', status: 'running' });
});

test('the prompt is sent trimmed (the server keeps it as sent); a saved prompt + Return still counts as that prompt', async () => {
  const { handlers, calls } = recorded();
  const t = await render(handlers, { initialCwd: 'D:\\Projects\\invoice-tool' });
  await fireEvent.changeText(t.getByTestId('new-prompt'), '\n\n  Fix the date test\n\n');
  await fireEvent.press(t.getByTestId('start-session'));
  await waitFor(() => expect(router.replace).toHaveBeenCalled());
  expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ cwd: 'D:\\Projects\\invoice-tool', prompt: 'Fix the date test' });
  const id = (router.replace as jest.Mock).mock.calls[0][0].params.id as string;
  expect(t.queryClient.getQueryData<SessionSummary>(['claude', 'session', id])).toMatchObject({ title: 'Fix the date test' });
  await t.unmount();

  const prompts = samplePrompts();
  const u = recorded({}, createClaudeMocks({ prompts }));
  const v = await render(u.handlers);
  const backup = prompts[6];
  await act(() => pickPrompt(backup));
  await fireEvent.changeText(v.getByTestId('new-prompt'), `${backup.text}\n`);
  await fireEvent.press(v.getByTestId('start-session'));
  await waitFor(() => expect(u.calls.some((c) => c.method === 'POST')).toBe(true));
  expect(u.calls.find((c) => c.method === 'POST')!.body).toEqual({ cwd: 'D:\\Projects\\scripts', prompt: backup.text.trim(), promptId: backup.id });
});

test('while starting: spinner instead of Start; a failure shows the PC’s reason inline and stays', async () => {
  let fail!: (e: unknown) => void;
  const t = await render({ ...createClaudeMocks(), 'POST /api/claude/sessions': () => new Promise((_r, rej) => (fail = rej)) }, { initialCwd: 'D:\\Projects\\gone' });
  await fireEvent.changeText(t.getByTestId('new-prompt'), 'Hello');
  await fireEvent.press(t.getByTestId('start-session'));
  expect(await t.findByTestId('start-pending')).toBeTruthy();
  await act(async () => fail(new ApiError(400, 'cwd_not_found', 'Folder does not exist')));
  expect(await t.findByText('Folder does not exist')).toBeTruthy();
  expect(router.replace).not.toHaveBeenCalled();
  expect(t.getByTestId('start-session')).toBeTruthy();
  // typing clears the error
  await fireEvent.changeText(t.getByTestId('new-prompt'), 'Hello again');
  expect(t.queryByTestId('new-error')).toBeNull();
});

test('client timeout while starting: says it is still starting on the PC (not "can’t reach") and refreshes Sessions', async () => {
  const { handlers, calls } = recorded({
    'POST /api/claude/sessions': () => {
      throw new ApiError(0, 'timeout', 'The PC took too long to answer.');
    },
  });
  const t = await render(handlers, { initialCwd: 'D:\\Projects\\portfolio-site' });
  await waitFor(() => expect(calls.some((c) => c.method === 'GET' && c.path === '/api/claude/sessions')).toBe(true));
  const before = calls.filter((c) => c.method === 'GET' && c.path === '/api/claude/sessions').length;
  await fireEvent.changeText(t.getByTestId('new-prompt'), 'Hello');
  await fireEvent.press(t.getByTestId('start-session'));
  expect(await t.findByText('Still starting on LAPTOP — check Sessions before starting it again.')).toBeTruthy();
  expect(t.queryByText(/Can’t reach/)).toBeNull();
  await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === '/api/claude/sessions').length).toBeGreaterThan(before));
  expect(router.replace).not.toHaveBeenCalled();
});

test('a picked saved prompt fills the text, sets its folder and is sent as promptId (until edited)', async () => {
  const prompts = samplePrompts();
  const { handlers, calls } = recorded({}, createClaudeMocks({ prompts }));
  const t = await render(handlers);
  const backup = prompts[6]; // has cwd D:\Projects\scripts
  await act(() => pickPrompt(backup));
  expect(t.getByTestId('new-prompt').props.value).toBe(backup.text);
  expect(t.getByTestId('folder-value').props.children).toBe('D:\\Projects\\scripts');
  await fireEvent.press(t.getByTestId('start-session'));
  await waitFor(() => expect(router.replace).toHaveBeenCalled());
  expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ cwd: 'D:\\Projects\\scripts', prompt: backup.text, promptId: backup.id });
  await t.unmount();

  const u = recorded({}, createClaudeMocks({ prompts }));
  const v = await render(u.handlers, { initialCwd: 'D:\\Projects\\blog' });
  await act(() => pickPrompt(prompts[0]));
  await fireEvent.changeText(v.getByTestId('new-prompt'), `${prompts[0].text} in the api folder`);
  await fireEvent.press(v.getByTestId('start-session'));
  await waitFor(() => expect(u.calls.some((c) => c.method === 'POST')).toBe(true));
  expect(u.calls.find((c) => c.method === 'POST')!.body).toEqual({ cwd: 'D:\\Projects\\blog', prompt: `${prompts[0].text} in the api folder` });
});

test('a folder picked in the folder picker becomes the folder', async () => {
  const t = await render();
  await act(() => pickFolder('C:\\Users\\me\\Desktop'));
  expect(t.getByTestId('folder-value').props.children).toBe('C:\\Users\\me\\Desktop');
});

test('accessory bar and folder row navigate inside the sheet; Photo opens the picker', async () => {
  const t = await render(createClaudeMocks(), { initialCwd: 'D:\\Projects\\invoice-tool' });
  await fireEvent.press(t.getByTestId('accessory-prompts'));
  expect(router.push).toHaveBeenCalledWith('/new/prompts');
  await fireEvent.press(t.getByTestId('accessory-folder'));
  expect(router.push).toHaveBeenLastCalledWith({ pathname: '/new/folder', params: { path: 'D:\\Projects\\invoice-tool' } });
  await fireEvent.press(t.getByTestId('folder-row'));
  expect(router.push).toHaveBeenCalledTimes(3);
  expect(t.getByTestId('accessory-photo').props.accessibilityState.disabled).toBe(false);
  await t.unmount();
  const none = await render(createClaudeMocks({ sessions: [] }));
  await fireEvent.press(none.getByTestId('folder-row'));
  expect(router.push).toHaveBeenLastCalledWith('/new/folder');
});

test('close: empty → straight back; with a prompt → "Discard this session?" first', async () => {
  const t = await render();
  await fireEvent.press(t.getByTestId('new-close'));
  await waitFor(() => expect(router.back).toHaveBeenCalledTimes(1));

  const keep = answerAlert('Cancel');
  await fireEvent.changeText(t.getByTestId('new-prompt'), 'Half a thought');
  await fireEvent.press(t.getByTestId('new-close'));
  await waitFor(() => expect(keep).toHaveBeenCalledWith('Discard this session?', 'Your prompt will be lost.', expect.any(Array), expect.any(Object)));
  expect(router.back).toHaveBeenCalledTimes(1);
  keep.mockRestore();

  answerAlert('Discard');
  (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
  await fireEvent.press(t.getByTestId('new-close'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/claude'));
});

test('closing while Start is pending: "Still starting on LAPTOP" (Wait / Close Anyway), a toast, no navigation later', async () => {
  const info = jest.spyOn(toast, 'info');
  let answer!: (v: unknown) => void;
  const base = createClaudeMocks();
  const t = await render({ ...base, 'POST /api/claude/sessions': (req) => new Promise((r) => (answer = () => r(base['POST /api/claude/sessions'](req)))) }, { initialCwd: 'D:\\Projects\\invoice-tool' });
  await fireEvent.changeText(t.getByTestId('new-prompt'), 'Fix the date test');
  await fireEvent.press(t.getByTestId('start-session'));
  await t.findByTestId('start-pending');
  // the prompt can't be edited any more: it was sent
  expect(t.getByTestId('new-prompt').props.editable).toBe(false);

  const wait = answerAlert('Wait');
  await fireEvent.press(t.getByTestId('new-close'));
  await waitFor(() => expect(wait).toHaveBeenCalledWith('Still starting on LAPTOP', 'It will appear in Sessions when it’s ready.', expect.any(Array), expect.any(Object)));
  expect(router.back).not.toHaveBeenCalled();
  wait.mockRestore();

  answerAlert('Close Anyway');
  await fireEvent.press(t.getByTestId('new-close'));
  await waitFor(() => expect(router.back).toHaveBeenCalledTimes(1));
  expect(info).toHaveBeenCalledWith('Starting on LAPTOP', 'It will appear in Sessions.');
  await t.unmount();
  await act(async () => answer(undefined));
  expect(router.replace).not.toHaveBeenCalled();
});

test('a start that fails after the sheet was closed is still reported', async () => {
  const error = jest.spyOn(toast, 'error');
  let fail!: (e: unknown) => void;
  const t = await render({ ...createClaudeMocks(), 'POST /api/claude/sessions': () => new Promise((_, reject) => (fail = reject)) }, { initialCwd: 'D:\\Projects\\invoice-tool' });
  await fireEvent.changeText(t.getByTestId('new-prompt'), 'Fix the date test');
  await fireEvent.press(t.getByTestId('start-session'));
  await t.findByTestId('start-pending');
  await t.unmount();
  await act(async () => fail(new ApiError(400, 'cwd_not_found', 'Folder does not exist')));
  expect(error).toHaveBeenCalledWith('The session didn’t start', expect.any(String));
});

test('keyboard: the sheet body is padded by the whole keyboard height and the accessory bar rides on it', async () => {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 393, height: 852, scale: 3, fontScale: 1 });
  jest.spyOn(LayoutAnimation, 'configureNext').mockImplementation(() => undefined);
  const t = await render(createClaudeMocks(), { initialCwd: 'D:\\Projects\\invoice-tool' });
  const body = () => t.getByTestId('accessory-bar').parent!;
  const bottomPad = () => StyleSheet.flatten(body().props.style).paddingBottom ?? 0;
  const barPad = () => StyleSheet.flatten(t.getByTestId('accessory-bar').props.style).paddingBottom;
  expect(bottomPad()).toBe(0);
  const restingBar = barPad();
  const kb = { duration: 250, easing: 'keyboard', endCoordinates: { screenX: 0, screenY: 852 - 336, width: 393, height: 336 } };
  await act(async () => DeviceEventEmitter.emit('keyboardWillChangeFrame', kb));
  expect(bottomPad()).toBe(336);
  expect(barPad()).toBe(8); // no home-indicator inset while the keyboard is up
  await act(async () => DeviceEventEmitter.emit('keyboardWillHide', { ...kb, endCoordinates: { ...kb.endCoordinates, screenY: 852 } }));
  expect(bottomPad()).toBe(0);
  expect(barPad()).toBe(restingBar);
});
