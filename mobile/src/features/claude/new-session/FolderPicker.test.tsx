/**
 * Folder picker: opens ON the current folder ("Use this folder" = that folder), ‹ up shows it ticked among its
 * siblings, browses down / up / to "This PC",
 * hands the folder back, errors with retry. Files API answered by local mock handlers (files-only shapes).
 */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { renderClaude as renderWithApp } from '@/features/claude/testing';
import { FolderPicker } from './FolderPicker';
import { takePickedFolder } from './handoff';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) } }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

afterEach(() => {
  jest.clearAllMocks();
  takePickedFolder();
});

const entry = (dir: string, name: string, type: 'dir' | 'file' = 'dir') => ({
  name,
  path: dir.endsWith('\\') ? `${dir}${name}` : `${dir}\\${name}`,
  type,
  size: type === 'dir' ? null : 10,
  modifiedAt: '2026-12-18T10:00:00Z',
  ext: '',
  hidden: false,
});

type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };
/** The list's scroll view (the RN jest mock passes the FlatList props through to it). */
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

const TREE: Record<string, { parent: string | null; items: ReturnType<typeof entry>[] }> = {
  'D:\\': { parent: null, items: [entry('D:\\', 'Projects'), entry('D:\\', 'Games')] },
  'D:\\Projects': { parent: 'D:\\', items: [entry('D:\\Projects', 'invoice-tool'), entry('D:\\Projects', 'portfolio-site'), entry('D:\\Projects', 'notes.txt', 'file')] },
  'D:\\Projects\\invoice-tool': { parent: 'D:\\Projects', items: [entry('D:\\Projects\\invoice-tool', 'src')] },
  'D:\\Projects\\invoice-tool\\src': { parent: 'D:\\Projects\\invoice-tool', items: [] },
  'D:\\Projects\\portfolio-site': { parent: 'D:\\Projects', items: [] },
};

function filesMocks(over: MockHandlers = {}): MockHandlers {
  return {
    'GET /api/files/roots': () => ({
      drives: [{ name: 'D:', path: 'D:\\', totalBytes: 1e12, freeBytes: 640e9 }],
      shortcuts: [{ id: 'desktop', name: 'Desktop', path: 'C:\\Users\\me\\Desktop' }],
    }),
    'GET /api/files/list': ({ query }) => {
      const node = TREE[query.path];
      if (!node) throw new ApiError(404, 'not_found', 'Folder not found');
      return { path: query.path, parent: node.parent, items: node.items, nextCursor: null, total: node.items.length };
    },
    ...over,
  };
}

test('opens on the current folder; "Use this folder" picks exactly that folder', async () => {
  const t = await renderWithApp(<FolderPicker current="D:\Projects\invoice-tool" />, { mocks: filesMocks() });
  expect(await t.findByTestId('folder-src')).toBeTruthy(); // its subfolders
  expect(t.getByText('invoice-tool')).toBeTruthy(); // title
  expect(t.getByTestId('folder-path').props.children).toBe('D:\\Projects\\invoice-tool');
  await fireEvent.press(t.getByTestId('use-folder'));
  expect(takePickedFolder()).toBe('D:\\Projects\\invoice-tool');
  expect(router.back).toHaveBeenCalled();
});

test('‹ up shows the current folder ticked among its siblings; files are not listed', async () => {
  const t = await renderWithApp(<FolderPicker current="D:\Projects\invoice-tool" />, { mocks: filesMocks() });
  await t.findByTestId('folder-src');
  await fireEvent.press(t.getByTestId('sheet-back'));
  expect(await t.findByLabelText('invoice-tool, current folder')).toBeTruthy();
  expect(t.getByText('Projects')).toBeTruthy(); // title
  expect(t.getByTestId('folder-path').props.children).toBe('D:\\Projects');
  expect(t.getByLabelText('portfolio-site')).toBeTruthy();
  expect(t.queryByText('notes.txt')).toBeNull();
});

test('browse down, up and up to "This PC"; ‹ at This PC leaves the picker', async () => {
  const t = await renderWithApp(<FolderPicker current="D:\Projects\invoice-tool" />, { mocks: filesMocks() });
  await fireEvent.press(await t.findByTestId('folder-src'));
  expect(await t.findByText('No folders here')).toBeTruthy();
  await fireEvent.press(t.getByTestId('sheet-back'));
  expect(await t.findByTestId('folder-src')).toBeTruthy();
  await fireEvent.press(t.getByTestId('sheet-back'));
  expect(await t.findByTestId('folder-invoice-tool')).toBeTruthy();
  await fireEvent.press(t.getByTestId('sheet-back'));
  expect(await t.findByTestId('folder-Games')).toBeTruthy();
  await fireEvent.press(t.getByTestId('sheet-back'));
  expect(await t.findByText('This PC')).toBeTruthy();
  expect(await t.findByText('Desktop')).toBeTruthy();
  expect(t.getByText('640 GB free')).toBeTruthy();
  expect(t.queryByTestId('use-folder')).toBeNull();
  await fireEvent.press(t.getByTestId('sheet-back'));
  expect(router.back).toHaveBeenCalled();
});

test('"Use this folder" hands the folder back and closes the picker', async () => {
  const t = await renderWithApp(<FolderPicker current="D:\Projects\invoice-tool" />, { mocks: filesMocks() });
  await t.findByTestId('folder-src');
  await fireEvent.press(t.getByTestId('sheet-back'));
  await fireEvent.press(await t.findByTestId('folder-portfolio-site'));
  await waitFor(() => expect(t.getByTestId('folder-path').props.children).toBe('D:\\Projects\\portfolio-site'));
  await fireEvent.press(t.getByTestId('use-folder'));
  expect(takePickedFolder()).toBe('D:\\Projects\\portfolio-site');
  expect(router.back).toHaveBeenCalled();
});

test('without a current folder it starts at This PC; drives open; errors offer a retry', async () => {
  let fail = true;
  const base = filesMocks();
  const t = await renderWithApp(<FolderPicker />, {
    mocks: filesMocks({
      'GET /api/files/list': (req) => {
        if (fail) throw new ApiError(503, 'drive_not_responding', 'The drive did not respond');
        return base['GET /api/files/list'](req);
      },
    }),
  });
  await fireEvent.press(await t.findByTestId('folder-D:'));
  expect(await t.findByText('Couldn’t open this folder')).toBeTruthy();
  expect(t.getByText('The drive did not respond')).toBeTruthy();
  fail = false;
  await fireEvent.press(t.getByTestId('retry-button'));
  expect(await t.findByTestId('folder-Projects')).toBeTruthy();
});

test('stops paging once a page reaches the files (folders come first): one /api/files/list call', async () => {
  const dir = 'D:\\Downloads';
  const calls: (string | undefined)[] = [];
  const t = await renderWithApp(<FolderPicker current={dir} />, {
    mocks: filesMocks({
      'GET /api/files/list': ({ query }) => {
        calls.push(query.cursor);
        const items = [entry(dir, 'Installers'), entry(dir, 'Photos'), ...Array.from({ length: 30 }, (_, i) => entry(dir, `file-${i}.zip`, 'file'))];
        return { path: dir, parent: 'D:\\', items, nextCursor: 'more-files', total: 5002 };
      },
    }),
  });
  expect(await t.findByTestId('folder-Installers')).toBeTruthy();
  expect(t.getByTestId('folder-Photos')).toBeTruthy();
  // The footer spinner coming and going re-fires onEndReached in a short list: it must not fetch file pages.
  await act(async () => scrollView(t).props.onEndReached({ distanceFromEnd: 0 }));
  await act(async () => scrollView(t).props.onEndReached({ distanceFromEnd: 0 }));
  await waitFor(() => expect(t.queryByText('file-0.zip')).toBeNull());
  expect(calls).toEqual([undefined]);
});

test('a folder that can’t be opened (e.g. deleted) can’t be used: ‹ up still works', async () => {
  const t = await renderWithApp(<FolderPicker current="D:\Projects\old-app" />, { mocks: filesMocks() });
  expect(await t.findByText('Couldn’t open this folder')).toBeTruthy();
  const use = t.getByTestId('use-folder');
  expect(use.props.accessibilityState).toMatchObject({ disabled: true });
  await fireEvent.press(use);
  expect(takePickedFolder()).toBeNull();
  expect(router.back).not.toHaveBeenCalled();
  await fireEvent.press(t.getByTestId('sheet-back'));
  expect(await t.findByTestId('folder-invoice-tool')).toBeTruthy();
  expect(t.getByTestId('use-folder').props.accessibilityState).toMatchObject({ disabled: false });
});
