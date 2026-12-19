/**
 * Saved Prompts (manage + picker): list from mocks, search, add / edit navigation, swipe delete (optimistic,
 * restored on failure), long press, pick hand-off, empty / error states, live refresh.
 * Side effects mocked: expo-router, haptics, Alert, the swipe gesture (renders its action buttons inline).
 */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Alert } from 'react-native';
import { toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { createClaudeMocks, samplePrompts } from '../mocks';
import type { Prompt } from '../types';
import { usePickedPrompt } from './picked';
import { PromptsManageScreen, PromptsPickerScreen } from './PromptsScreens';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) } }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const methods = { close: jest.fn(), openLeft: jest.fn(), openRight: jest.fn(), reset: jest.fn() };
  return {
    __esModule: true,
    default: ({ children, renderRightActions }: { children: unknown; renderRightActions?: (...a: unknown[]) => unknown }) =>
      React.createElement(View, null, children, renderRightActions?.({ value: 1 }, { value: 0 }, methods)),
  };
});

let successSpy: jest.SpyInstance;
let errorSpy: jest.SpyInstance;
beforeEach(() => {
  successSpy = jest.spyOn(toast, 'success').mockImplementation(() => 0);
  errorSpy = jest.spyOn(toast, 'error').mockImplementation(() => 0);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

const prompts = samplePrompts(Date.parse('2026-12-18T12:00:00Z'));
const first = prompts[0];

async function manage(mocks: MockHandlers = createClaudeMocks({ prompts })) {
  return renderWithApp(<PromptsManageScreen />, { mocks });
}

test('design list: title + one-line prompt, in the server order', async () => {
  const t = await manage();
  expect(await t.findByText('Run tests and fix failures')).toBeTruthy();
  expect(t.getByText('Saved Prompts')).toBeTruthy();
  expect(t.getByText('Run the full suite and fix anything that fails')).toBeTruthy();
  expect(t.getByText('Make it faster')).toBeTruthy();
  expect(t.getByPlaceholderText('Search')).toBeTruthy();
  const label = t.getByTestId(`prompt-row-${prompts[6].id}`).props.accessibilityLabel;
  expect(label).toContain('in D:\\Projects\\scripts');
});

test('search asks the PC (q=) after a short pause, shows "No results", and clears', async () => {
  const base = createClaudeMocks({ prompts });
  const get = jest.fn(base['GET /api/claude/prompts']);
  const t = await manage({ ...base, 'GET /api/claude/prompts': get });
  await t.findByText('Write a README');
  await fireEvent.changeText(t.getByTestId('prompt-search'), 'readme');
  await waitFor(() => expect(t.queryByText('Make it faster')).toBeNull());
  expect(t.getByText('Write a README')).toBeTruthy();
  expect(get.mock.calls.at(-1)![0].query.q).toBe('readme');

  await fireEvent.changeText(t.getByTestId('prompt-search'), 'zzz');
  expect(await t.findByText('No results')).toBeTruthy();
  expect(t.getByText('No saved prompt matches “zzz”.')).toBeTruthy();

  await fireEvent.press(t.getByLabelText('Clear search'));
  expect(await t.findByText('Make it faster')).toBeTruthy();
});

test('tap → edit screen; + → new prompt; ‹ → back', async () => {
  const t = await manage();
  await t.findByText('Review my last commit');
  await fireEvent.press(t.getByTestId(`prompt-row-${prompts[1].id}`));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/claude/prompt', params: { id: prompts[1].id } });
  await fireEvent.press(t.getByLabelText('New prompt'));
  expect(router.push).toHaveBeenCalledWith('/claude/prompt');
  await fireEvent.press(t.getByLabelText('Back'));
  expect(router.back).toHaveBeenCalled();
  (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
  await fireEvent.press(t.getByLabelText('Back'));
  expect(router.replace).toHaveBeenCalledWith('/claude');
});

test('swipe Delete removes the row at once and tells the PC', async () => {
  const base = createClaudeMocks({ prompts });
  const del = jest.fn(base['DELETE /api/claude/prompts/:id']);
  const mocks = { ...base, 'DELETE /api/claude/prompts/:id': del };
  const t = await manage(mocks);
  await t.findByText(first.title);
  await fireEvent.press(t.getByTestId(`prompt-delete-${first.id}`));
  await waitFor(() => expect(t.queryByText(first.title)).toBeNull());
  expect(del).toHaveBeenCalledWith(expect.objectContaining({ params: { id: first.id } }));
  await waitFor(() => expect(successSpy).toHaveBeenCalledWith('Prompt deleted'));
});

test('a failed delete puts the row back and shows why', async () => {
  const mocks = {
    ...createClaudeMocks({ prompts }),
    'DELETE /api/claude/prompts/:id': () => {
      throw new ApiError(0, 'network', 'offline');
    },
  };
  const t = await manage(mocks);
  await t.findByText(first.title);
  await fireEvent.press(t.getByTestId(`prompt-delete-${first.id}`));
  await waitFor(() => expect(errorSpy).toHaveBeenCalledWith('Couldn’t delete the prompt', 'Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.'));
  expect(await t.findByText(first.title)).toBeTruthy();
});

test('two quick deletes, the first fails: both toasts show, only the failed row comes back', async () => {
  const second = prompts[1];
  const base = createClaudeMocks({ prompts });
  let failFirst!: () => void;
  let finishSecond!: () => void;
  const mocks = {
    ...base,
    'DELETE /api/claude/prompts/:id': (req: Parameters<MockHandlers[string]>[0]) =>
      req.params.id === first.id
        ? new Promise((_r, reject) => (failFirst = () => reject(new ApiError(0, 'network', 'offline'))))
        : new Promise((resolve) => (finishSecond = () => resolve(base['DELETE /api/claude/prompts/:id'](req)))),
  };
  const t = await manage(mocks);
  await t.findByText(first.title);
  await fireEvent.press(t.getByTestId(`prompt-delete-${first.id}`));
  await fireEvent.press(t.getByTestId(`prompt-delete-${second.id}`));
  await waitFor(() => expect(t.queryByText(second.title)).toBeNull());
  expect(t.queryByText(first.title)).toBeNull();

  // The FIRST delete fails while the second is still in flight.
  await act(async () => failFirst());
  await waitFor(() => expect(errorSpy).toHaveBeenCalledWith('Couldn’t delete the prompt', 'Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.'));
  expect(await t.findByText(first.title)).toBeTruthy();
  // …and the refetch after it must not bring the still-deleting row back.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  expect(t.queryByText(second.title)).toBeNull();

  await act(async () => finishSecond());
  await waitFor(() => expect(successSpy).toHaveBeenCalledWith('Prompt deleted'));
  expect(successSpy).toHaveBeenCalledTimes(1);
  expect(errorSpy).toHaveBeenCalledTimes(1);
  expect(t.getByText(first.title)).toBeTruthy();
  expect(t.queryByText(second.title)).toBeNull();
});

test('long press (manage) asks before deleting', async () => {
  const alert = jest.spyOn(Alert, 'alert');
  const t = await manage();
  await t.findByText(first.title);
  alert.mockImplementationOnce((_t, _m, buttons) => buttons?.find((b) => b.text === 'Cancel')?.onPress?.());
  await fireEvent(t.getByTestId(`prompt-row-${first.id}`), 'longPress');
  expect(alert.mock.calls[0][0]).toBe(`Delete “${first.title}”?`);
  expect(t.getByText(first.title)).toBeTruthy();

  alert.mockImplementationOnce((_t, _m, buttons) => buttons?.find((b) => b.text === 'Delete')?.onPress?.());
  await fireEvent(t.getByTestId(`prompt-row-${first.id}`), 'longPress');
  await waitFor(() => expect(t.queryByText(first.title)).toBeNull());
});

test('VoiceOver: one element per row with the swipe actions in the rotor; Delete asks first there', async () => {
  const base = createClaudeMocks({ prompts });
  const del = jest.fn(base['DELETE /api/claude/prompts/:id']);
  const t = await manage({ ...base, 'DELETE /api/claude/prompts/:id': del });
  await t.findByText(first.title);
  const row = () => t.getByTestId(`prompt-row-a11y-${first.id}`);
  expect(row().props.accessible).toBe(true);
  expect(row().props.accessibilityLabel).toBe(`${first.title}, ${first.text}`);
  expect(row().props.accessibilityActions).toEqual([{ name: 'activate' }, { name: 'delete', label: 'Delete' }]);

  await fireEvent(row(), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
  expect(router.push).toHaveBeenCalledWith({ pathname: '/claude/prompt', params: { id: first.id } });

  const alert = jest.spyOn(Alert, 'alert').mockImplementationOnce((_t, _m, buttons) => buttons?.find((b) => b.text === 'Cancel')?.onPress?.());
  await fireEvent(row(), 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
  expect(alert.mock.calls[0][0]).toBe(`Delete “${first.title}”?`);
  expect(del).not.toHaveBeenCalled();
  alert.mockImplementationOnce((_t, _m, buttons) => buttons?.find((b) => b.text === 'Delete')?.onPress?.());
  await fireEvent(row(), 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
  await waitFor(() => expect(t.queryByText(first.title)).toBeNull());
  expect(del).toHaveBeenCalledTimes(1);
});

test('empty library: invitation to add the first prompt', async () => {
  const t = await manage(createClaudeMocks({ prompts: [] }));
  expect(await t.findByText('No saved prompts')).toBeTruthy();
  await fireEvent.press(t.getByText('New Prompt'));
  expect(router.push).toHaveBeenCalledWith('/claude/prompt');
});

test('error → Try again', async () => {
  let fail = true;
  const base = createClaudeMocks({ prompts });
  const t = await manage({
    ...base,
    'GET /api/claude/prompts': (req) => {
      if (fail) throw new ApiError(500, 'internal', 'Internal Server Error');
      return base['GET /api/claude/prompts'](req);
    },
  });
  expect(await t.findByText('Couldn’t load prompts')).toBeTruthy();
  expect(t.getByText('Something went wrong on LAPTOP.')).toBeTruthy();
  fail = false;
  await fireEvent.press(t.getByTestId('retry-button'));
  expect(await t.findByText(first.title)).toBeTruthy();
});

test('claude.prompts.changed refetches (edits from the PC show up)', async () => {
  const t = await manage();
  await t.findByText(first.title);
  await t.client.post('/api/claude/prompts', { title: 'Added on the PC', text: 'Hello' });
  expect(t.queryByText('Added on the PC')).toBeNull();
  await act(async () => t.events.emit('claude.prompts.changed', { action: 'created', id: 'x' }));
  expect(await t.findByText('Added on the PC')).toBeTruthy();
});

describe('picker (New Session sheet)', () => {
  function Receiver({ onPick }: { onPick: (p: Prompt) => void }) {
    usePickedPrompt(onPick);
    return null;
  }

  test('tap = use the prompt: handed to New Session, then back', async () => {
    const onPick = jest.fn();
    const t = await renderWithApp(
      <>
        <Receiver onPick={onPick} />
        <PromptsPickerScreen />
      </>,
      { mocks: createClaudeMocks({ prompts }) },
    );
    await t.findByText('Explain this error');
    expect(t.getByTestId(`prompt-row-${prompts[2].id}`).props.accessibilityHint).toBe('Uses this prompt for the new session');
    await fireEvent.press(t.getByTestId(`prompt-row-${prompts[2].id}`));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: prompts[2].id, text: 'Explain the attached error and the fix' }));
    expect(router.back).toHaveBeenCalled();
  });

  test('swipe Edit / long press → editor inside the sheet; + → new', async () => {
    const t = await renderWithApp(<PromptsPickerScreen />, { mocks: createClaudeMocks({ prompts }) });
    await t.findByText(first.title);
    await fireEvent.press(t.getByTestId(`prompt-edit-${first.id}`));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/new/prompt', params: { id: first.id } });
    await fireEvent(t.getByTestId(`prompt-row-${prompts[1].id}`), 'longPress');
    expect(router.push).toHaveBeenCalledWith({ pathname: '/new/prompt', params: { id: prompts[1].id } });
    // VoiceOver: Edit in the rotor too
    const row = t.getByTestId(`prompt-row-a11y-${prompts[3].id}`);
    expect(row.props.accessibilityActions.map((a: { name: string }) => a.name)).toEqual(['activate', 'edit', 'delete']);
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'edit' } });
    expect(router.push).toHaveBeenCalledWith({ pathname: '/new/prompt', params: { id: prompts[3].id } });
    await fireEvent.press(t.getByLabelText('New prompt'));
    expect(router.push).toHaveBeenCalledWith('/new/prompt');
    (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
    await fireEvent.press(t.getByLabelText('Back'));
    expect(router.replace).toHaveBeenCalledWith('/new');
  });
});
