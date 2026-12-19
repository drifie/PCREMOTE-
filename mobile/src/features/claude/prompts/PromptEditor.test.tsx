/**
 * Prompt editor: add (POST), edit (PUT), validation from the PC, delete with confirm, discard confirm (‹ button and
 * swipe-back / sheet dismiss via usePreventRemove), not found, no refetch of a deleted prompt.
 * Side effects mocked: haptics, Alert, toast, expo-router (TopBar's settings button import, usePreventRemove).
 */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { toast } from '@/core/ui';
import type { MockHandlers } from '@/shared/mock';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { createClaudeMocks, samplePrompts } from '../mocks';
import { PromptEditor } from './PromptEditor';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
/** What the editor last told usePreventRemove: guard on/off, the blocked-navigation callback, the release function. */
const mockGuard = {
  active: false,
  callback: undefined as undefined | ((o: { data: { action: unknown }; repeat: () => void }) => void),
  allow: jest.fn(),
};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  usePreventRemove: (active: boolean, callback: typeof mockGuard.callback) => {
    mockGuard.active = active;
    mockGuard.callback = callback;
    return mockGuard.allow;
  },
}));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

let successSpy: jest.SpyInstance;
beforeEach(() => {
  successSpy = jest.spyOn(toast, 'success').mockImplementation(() => 0);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

const prompts = samplePrompts(Date.parse('2026-12-18T12:00:00Z'));
const nightly = prompts[6];

function answerAlert(button: string) {
  return jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.text === button)?.onPress?.());
}

async function editor(props: { id?: string; variant?: 'tab' | 'sheet' }, mocks: MockHandlers = createClaudeMocks({ prompts })) {
  const onDone = jest.fn();
  const t = await renderWithApp(<PromptEditor variant={props.variant ?? 'tab'} id={props.id} onDone={onDone} />, { mocks });
  return { ...t, onDone };
}

describe('new prompt', () => {
  test('Save stays off until there is a title and a prompt; then POST, toast, close', async () => {
    const base = createClaudeMocks({ prompts });
    const post = jest.fn(base['POST /api/claude/prompts']);
    const t = await editor({}, { ...base, 'POST /api/claude/prompts': post });
    expect(t.getByText('New Prompt')).toBeTruthy();
    expect(t.queryByText('Delete Prompt')).toBeNull();
    const save = () => t.getByLabelText('Add prompt');
    expect(save().props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(t.getByTestId('prompt-title'), 'Deploy  it');
    expect(save().props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(t.getByTestId('prompt-text'), 'Deploy the blog to staging');
    await fireEvent.changeText(t.getByTestId('prompt-folder'), '  D:\\Projects\\blog ');
    expect(save().props.accessibilityState).toMatchObject({ disabled: false });
    await fireEvent.press(save());
    await waitFor(() => expect(t.onDone).toHaveBeenCalled());
    expect(post.mock.calls[0][0].body).toEqual({ title: 'Deploy  it', text: 'Deploy the blog to staging', cwd: 'D:\\Projects\\blog' });
    expect(successSpy).toHaveBeenCalledWith('Prompt added');
  });

  test('the PC rejects a bad folder → the message stays on screen, nothing closes', async () => {
    const t = await editor({});
    await fireEvent.changeText(t.getByTestId('prompt-title'), 'Deploy');
    await fireEvent.changeText(t.getByTestId('prompt-text'), 'Go');
    await fireEvent.changeText(t.getByTestId('prompt-folder'), 'projects/blog');
    await fireEvent.press(t.getByLabelText('Add prompt'));
    expect(await t.findByText('Folder must be an absolute path like C:\\Users\\you\\project')).toBeTruthy();
    expect(t.onDone).not.toHaveBeenCalled();
    // typing clears the error
    await fireEvent.changeText(t.getByTestId('prompt-folder'), 'D:\\Projects\\blog');
    expect(t.queryByTestId('prompt-error')).toBeNull();
  });

  test('cancel with typed text asks to discard; empty form closes at once', async () => {
    const alert = answerAlert('Cancel');
    const t = await editor({});
    await fireEvent.press(t.getByLabelText('Cancel'));
    await waitFor(() => expect(t.onDone).toHaveBeenCalledTimes(1));
    expect(alert).not.toHaveBeenCalled();

    await fireEvent.changeText(t.getByTestId('prompt-text'), 'half a thought');
    await fireEvent.press(t.getByLabelText('Cancel'));
    expect(alert.mock.calls[0][0]).toBe('Discard changes?');
    expect(t.onDone).toHaveBeenCalledTimes(1);
    alert.mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.text === 'Discard')?.onPress?.());
    await fireEvent.press(t.getByLabelText('Cancel'));
    await waitFor(() => expect(t.onDone).toHaveBeenCalledTimes(2));
    expect(mockGuard.allow).toHaveBeenCalled(); // the guard is dropped before our own navigation
  });

  test('swipe-back / sheet dismiss with unsaved edits asks first; Discard lets it go, Cancel keeps the editor', async () => {
    const t = await editor({ variant: 'sheet' });
    expect(mockGuard.active).toBe(false); // nothing typed → leaving is free
    await fireEvent.changeText(t.getByTestId('prompt-text'), 'half a thought');
    expect(mockGuard.active).toBe(true);

    const alert = answerAlert('Cancel');
    const repeat = jest.fn();
    await act(async () => mockGuard.callback!({ data: { action: { type: 'GO_BACK' } }, repeat }));
    expect(alert.mock.calls[0][0]).toBe('Discard changes?');
    expect(repeat).not.toHaveBeenCalled();

    alert.mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.text === 'Discard')?.onPress?.());
    await act(async () => mockGuard.callback!({ data: { action: { type: 'GO_BACK' } }, repeat }));
    expect(repeat).toHaveBeenCalledTimes(1);
    expect(mockGuard.active).toBe(false);
  });

  test('after a save the guard is off, so closing does not ask', async () => {
    const t = await editor({});
    await fireEvent.changeText(t.getByTestId('prompt-title'), 'Deploy');
    await fireEvent.changeText(t.getByTestId('prompt-text'), 'Deploy the blog');
    expect(mockGuard.active).toBe(true);
    const alert = jest.spyOn(Alert, 'alert');
    await fireEvent.press(t.getByLabelText('Add prompt'));
    await waitFor(() => expect(t.onDone).toHaveBeenCalled());
    expect(mockGuard.allow).toHaveBeenCalled();
    expect(mockGuard.active).toBe(false);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('edit prompt', () => {
  test('loads the prompt (title, folder, text), saves changes with PUT', async () => {
    const base = createClaudeMocks({ prompts });
    const put = jest.fn(base['PUT /api/claude/prompts/:id']);
    const t = await editor({ id: nightly.id, variant: 'sheet' }, { ...base, 'PUT /api/claude/prompts/:id': put });
    expect(await t.findByDisplayValue('Nightly backup check')).toBeTruthy();
    expect(t.getByText('Edit Prompt')).toBeTruthy();
    expect(t.getByDisplayValue('D:\\Projects\\scripts')).toBeTruthy();
    expect(t.getByDisplayValue(nightly.text)).toBeTruthy();
    // nothing changed yet → nothing to save
    expect(t.getByLabelText('Save prompt').props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(t.getByTestId('prompt-folder'), '');
    await fireEvent.press(t.getByLabelText('Save prompt'));
    await waitFor(() => expect(t.onDone).toHaveBeenCalled());
    expect(put.mock.calls[0][0]).toMatchObject({ params: { id: nightly.id }, body: { title: nightly.title, text: nightly.text, cwd: null } });
    expect(successSpy).toHaveBeenCalledWith('Prompt saved');
  });

  test('Delete Prompt asks first, then deletes and closes', async () => {
    const base = createClaudeMocks({ prompts });
    const del = jest.fn(base['DELETE /api/claude/prompts/:id']);
    const t = await editor({ id: nightly.id }, { ...base, 'DELETE /api/claude/prompts/:id': del });
    await t.findByDisplayValue('Nightly backup check');
    const alert = answerAlert('Cancel');
    await fireEvent.press(t.getByText('Delete Prompt'));
    expect(alert.mock.calls[0][0]).toBe('Delete “Nightly backup check”?');
    expect(del).not.toHaveBeenCalled();
    alert.mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.text === 'Delete')?.onPress?.());
    await fireEvent.press(t.getByText('Delete Prompt'));
    await waitFor(() => expect(t.onDone).toHaveBeenCalled());
    expect(del).toHaveBeenCalledTimes(1);
    expect(successSpy).toHaveBeenCalledWith('Prompt deleted');
  });

  test('a deleted prompt is not fetched again while the editor is still on screen (no 404 flash)', async () => {
    const base = createClaudeMocks({ prompts });
    const get = jest.fn(base['GET /api/claude/prompts/:id']);
    const t = await editor({ id: nightly.id }, { ...base, 'GET /api/claude/prompts/:id': get });
    await t.findByDisplayValue('Nightly backup check');
    expect(get).toHaveBeenCalledTimes(1);
    answerAlert('Delete');
    await fireEvent.press(t.getByText('Delete Prompt'));
    await waitFor(() => expect(t.onDone).toHaveBeenCalled());
    // the PC says the prompts changed (as it does after a delete) — the open editor must not refetch its prompt
    await act(async () => t.events.emit('claude.prompts.changed', { action: 'deleted', id: nightly.id }));
    await act(async () => t.queryClient.invalidateQueries({ queryKey: ['claude', 'prompts'] }));
    expect(get).toHaveBeenCalledTimes(1);
    expect(t.queryByText('Prompt not found')).toBeNull();
    expect(t.getByDisplayValue('Nightly backup check')).toBeTruthy();
  });

  test('a prompt deleted elsewhere → "Prompt not found" without a retry', async () => {
    const t = await editor({ id: '00000000-0000-4000-8000-0000000000ff' });
    expect(await t.findByText('Prompt not found')).toBeTruthy();
    expect(t.queryByTestId('retry-button')).toBeNull();
    expect(t.queryByTestId('prompt-title')).toBeNull();
  });
});
