/** The Claude section's route files render the right screens and pass their params. */
import { fireEvent, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Alert } from 'react-native';
import ClaudeIndex from '@/app/(tabs)/claude/index';
import TabPromptRoute from '@/app/(tabs)/claude/prompt';
import TabPromptsRoute from '@/app/(tabs)/claude/prompts';
import NewPromptRoute from '@/app/new/prompt';
import NewPromptsRoute from '@/app/new/prompts';
import NewFolderRoute from '@/app/new/folder';
import NewSessionRoute from '@/app/new/index';
import SessionRoute from '@/app/session/[id]';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { createClaudeMocks, samplePrompts } from './mocks';
import { resetOutbox } from '@/features/claude/chat/outbox';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(() => ({})),
  usePreventRemove: jest.fn(() => jest.fn()),
}));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { __esModule: true, default: ({ children }: { children: unknown }) => React.createElement(View, null, children) };
});

// Pending messages and drafts outlive the chat screen (outbox.ts): start every test empty.
afterEach(() => resetOutbox());
afterEach(() => jest.clearAllMocks());

const prompts = samplePrompts();

test('(tabs)/claude → Sessions', async () => {
  const t = await renderWithApp(<ClaudeIndex />, { mocks: createClaudeMocks() });
  expect(await t.findByText('portfolio-site')).toBeTruthy();
  expect(t.getByTestId('sessions-screen')).toBeTruthy();
});

test('(tabs)/claude/prompts → manage; new/prompts → picker', async () => {
  const a = await renderWithApp(<TabPromptsRoute />, { mocks: createClaudeMocks({ prompts }) });
  expect(await a.findByText('Run tests and fix failures')).toBeTruthy();
  expect(a.getByTestId('prompts-screen')).toBeTruthy();
  await a.unmount();
  const b = await renderWithApp(<NewPromptsRoute />, { mocks: createClaudeMocks({ prompts }) });
  expect(await b.findByText('Run tests and fix failures')).toBeTruthy();
  expect(b.getByTestId('prompts-picker')).toBeTruthy();
});

test('prompt editor routes read ?id= and go back when done (fallback without history)', async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: prompts[1].id });
  const t = await renderWithApp(<TabPromptRoute />, { mocks: createClaudeMocks({ prompts }) });
  expect(await t.findByDisplayValue('Review my last commit')).toBeTruthy();
  await fireEvent.press(t.getByLabelText('Cancel'));
  await waitFor(() => expect(router.back).toHaveBeenCalled());
  await t.unmount();

  (useLocalSearchParams as jest.Mock).mockReturnValue({});
  (router.canGoBack as jest.Mock).mockReturnValue(false);
  jest.spyOn(Alert, 'alert');
  const n = await renderWithApp(<NewPromptRoute />, { mocks: createClaudeMocks({ prompts }) });
  expect(n.getByText('New Prompt')).toBeTruthy();
  await fireEvent.press(n.getByLabelText('Cancel'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/new/prompts'));
  (router.canGoBack as jest.Mock).mockReturnValue(true);
});

test('session/[id] → the chat for ?id', async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 's2' });
  const t = await renderWithApp(<SessionRoute />, { mocks: createClaudeMocks() });
  expect(await t.findByText('Add tax rounding and run the tests')).toBeTruthy();
  expect(t.getByTestId('chat-screen')).toBeTruthy();
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
});

test('new → New Session (with ?cwd / ?prompt); new/folder → picker on ?path', async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ cwd: 'D:\\Projects\\scripts', prompt: 'Check the log' });
  const t = await renderWithApp(<NewSessionRoute />, { mocks: createClaudeMocks() });
  expect(t.getByTestId('new-session')).toBeTruthy();
  expect(t.getByTestId('folder-value').props.children).toBe('D:\\Projects\\scripts');
  expect(t.getByTestId('new-prompt').props.value).toBe('Check the log');
  await t.unmount();

  (useLocalSearchParams as jest.Mock).mockReturnValue({ path: 'D:\\Projects\\scripts' });
  const f = await renderWithApp(<NewFolderRoute />, {
    mocks: { 'GET /api/files/list': ({ query }) => ({ path: query.path, parent: 'D:\\', items: [], nextCursor: null, total: 0 }) },
  });
  expect(f.getByTestId('folder-picker')).toBeTruthy();
  expect(f.getByTestId('folder-path').props.children).toBe('D:\\Projects\\scripts'); // opens on the current folder
  await f.findByText('No folders here');
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
});
