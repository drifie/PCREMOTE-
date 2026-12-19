import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import FilesLayout from '@/app/(tabs)/files/_layout';
import FileRoute from '@/app/(tabs)/files/file';
import FilesRoute from '@/app/(tabs)/files/index';
import { toast } from '@/core/ui';
import { ApiError, type ApiClient } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { renderWithApp } from '@/shared/testing';
import { EntryRow } from './components/EntryRow';
import { FileScreen } from './FileScreen';
import { FilesScreen } from './FilesScreen';
import { FolderScreen } from './FolderScreen';
import { filesMocks, mockList, mockStat } from './mocks';
import { resetListPrefs, setListPrefs } from './prefs';
import { LIVE_REFRESH_MS } from './refresh';
import { RootsScreen } from './RootsScreen';
import { resetUploads, startUpload } from './upload/store';

jest.mock('expo-router', () => {
  const navState = { current: undefined as unknown };
  return {
    router: { push: jest.fn(), back: jest.fn(), dismiss: jest.fn(), replace: jest.fn() },
    useNavigation: () => ({ getState: () => navState.current }),
    useFocusEffect: jest.fn(),
    useIsFocused: jest.fn(() => true),
    useLocalSearchParams: jest.fn(() => ({})),
    Stack: () => null,
    __navState: navState,
  };
});
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));

const expoRouter = jest.requireMock('expo-router') as {
  router: Record<string, jest.Mock>;
  useFocusEffect: jest.Mock;
  useIsFocused: jest.Mock;
  useLocalSearchParams: jest.Mock;
  __navState: { current: unknown };
};
const { router } = expoRouter;
const PROJECTS = 'D:\\Projects';

type Node = { props: Record<string, any>; children: (Node | string)[] };
/** Host elements under `root` (depth-first) matching `pred`. */
function findHosts(root: unknown, pred: (n: Node) => boolean): Node[] {
  const out: Node[] = [];
  const stack: (Node | string)[] = [root as Node];
  while (stack.length) {
    const n = stack.shift()!;
    if (typeof n === 'string' || !n) continue;
    if (n.props && pred(n)) out.push(n);
    stack.push(...(n.children ?? []));
  }
  return out;
}
/**
 * VoiceOver can focus `el` on its own: no ancestor is an accessibility element (an `accessible` ancestor makes iOS
 * read the whole group as one element and its buttons can no longer be reached).
 */
function reachableByVoiceOver(el: { parent: unknown }): boolean {
  for (let n = el.parent as { props?: { accessible?: boolean }; parent: unknown } | null; n; n = n.parent as typeof n) {
    if (n.props?.accessible) return false;
  }
  return true;
}
const listOf = (t: { getByTestId: (id: string) => unknown }) => findHosts(t.getByTestId('files-folder'), (n) => typeof n.props.onEndReached === 'function')[0];

/** filesMocks with a spy on every list call. */
function spyMocks(extra: MockHandlers = {}) {
  const calls: Record<string, string>[] = [];
  const mocks: MockHandlers = {
    ...filesMocks,
    'GET /api/files/list': (req) => {
      calls.push(req.query);
      return filesMocks['GET /api/files/list'](req);
    },
    ...extra,
  };
  return { mocks, calls, listCalls: () => calls.filter((q) => q.limit !== '1') };
}

beforeEach(() => {
  resetListPrefs();
  expoRouter.__navState.current = undefined;
});
afterEach(() => {
  jest.clearAllMocks();
  toast.dismiss(); // no toast timer left running after a test
});

describe('This PC (roots)', () => {
  test('shows folders and drives with free space; tapping opens them', async () => {
    const t = await renderWithApp(<RootsScreen />, { mocks: filesMocks });
    expect(t.getByText('This PC')).toBeTruthy();
    expect(t.getByTestId('skeleton')).toBeTruthy();
    await t.findByText('Desktop');
    expect(t.getByText('Folders')).toBeTruthy();
    expect(t.getByText('Drives')).toBeTruthy();
    expect(t.getByText('182 GB free of 512 GB')).toBeTruthy();
    expect(t.getByLabelText('Drive D, 640 GB free of 1 TB')).toBeTruthy();
    await fireEvent.press(t.getByTestId('root-drive-D'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/files', params: { path: 'D:\\' } });
    await fireEvent.press(t.getByTestId('root-downloads'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/files', params: { path: 'C:\\Users\\me\\Downloads' } });
  });

  test('network error → retry recovers', async () => {
    let fail = true;
    const mocks: MockHandlers = {
      'GET /api/files/roots': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return filesMocks['GET /api/files/roots'](req);
      },
    };
    const t = await renderWithApp(<RootsScreen />, { mocks });
    await t.findByTestId('files-error');
    expect(t.getByText(/Can’t reach LAPTOP/)).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByTestId('retry-button'));
    await t.findByText('Desktop');
  });

  test('nothing reported → empty state', async () => {
    const t = await renderWithApp(<RootsScreen />, { mocks: { 'GET /api/files/roots': () => ({ drives: [], shortcuts: [] }) } });
    await t.findByText('Nothing to show');
  });
});

describe('Folder', () => {
  test('matches the design: title, mono path, rows with counts and sizes, newest first', async () => {
    const { mocks, listCalls } = spyMocks();
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
    expect(t.getByText('Projects')).toBeTruthy();
    expect(t.getByText(PROJECTS)).toBeTruthy();
    await t.findByText('invoice-tool');
    expect(await t.findByText('24 items')).toBeTruthy();
    expect(await t.findByText('57 items')).toBeTruthy();
    expect(await t.findByText('9 items')).toBeTruthy();
    expect(t.getByText(/^2\.4 MB · /)).toBeTruthy();
    expect(t.getByText(/^148 MB · /)).toBeTruthy();
    expect(t.getByText(/^3 KB · /)).toBeTruthy();
    expect(listCalls()[0]).toMatchObject({ path: PROJECTS, sort: 'date', order: 'desc', limit: '200' });
    expect(listCalls()[0].showHidden).toBeUndefined();
    const names = t.getAllByTestId(/^entry-/).map((n) => n.props.testID);
    expect(names).toEqual([
      'entry-invoice-tool',
      'entry-portfolio-site',
      'entry-scripts',
      'entry-invoice-2026-12.pdf',
      'entry-demo-recording.mp4',
      'entry-notes.txt',
    ]);
  });

  test('folders push the same route with the new path; files open the file screen', async () => {
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('entry-invoice-tool'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/files', params: { path: 'D:\\Projects\\invoice-tool' } });
    await fireEvent.press(t.getByTestId('entry-notes.txt'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/files/file', params: { path: 'D:\\Projects\\notes.txt' } });
  });

  test('small images get a thumbnail from the download URL', async () => {
    const t = await renderWithApp(<FolderScreen path={'C:\\Users\\me\\Pictures'} />, { mocks: filesMocks });
    await t.findByText('IMG_2041.jpg');
    const row = t.getByTestId('entry-IMG_2041.jpg');
    const img = findHosts(row, (n) => JSON.stringify(n.props.source ?? '').includes('mock:///api/files/download'));
    expect(img).toHaveLength(1);
    expect(JSON.stringify(img[0].props.source)).toContain('path=C%3A%5CUsers%5Cme%5CPictures%5CIMG_2041.jpg');
    // a folder row in the same list has an icon tile, no image
    expect(findHosts(t.getByTestId('entry-Camera Roll'), (n) => n.props.source !== undefined)).toHaveLength(0);
  });

  test('a folder we may not count just says "Folder"', async () => {
    const mocks: MockHandlers = {
      ...filesMocks,
      'GET /api/files/list': (req) => {
        if (req.query.limit === '1') throw new ApiError(403, 'access_denied', 'no');
        return mockList(req.query);
      },
    };
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
    await t.findByText('invoice-tool');
    await waitFor(() => expect(t.getAllByText('Folder')).toHaveLength(3));
  });

  test('loads the next page at the end of the list', async () => {
    const { mocks, listCalls } = spyMocks();
    const t = await renderWithApp(<FolderScreen path={'C:\\Users\\me\\Downloads'} />, { mocks });
    await t.findByText('src');
    expect(listCalls()).toHaveLength(1);
    const list = listOf(t);
    await act(async () => list.props.onEndReached());
    await waitFor(() => expect(listCalls()).toHaveLength(2));
    expect(listCalls()[1].cursor).toBe('date:desc:200');
    await act(async () => list.props.onEndReached());
    expect(listCalls()).toHaveLength(2); // no more pages
  });

  test('search filters by name and loads every page of a big folder', async () => {
    const { mocks, listCalls } = spyMocks();
    const t = await renderWithApp(<FolderScreen path={'C:\\Users\\me\\Downloads'} />, { mocks });
    await t.findByText('src');
    await fireEvent.press(t.getByTestId('files-search-button'));
    await fireEvent.changeText(t.getByTestId('files-search-input'), 'ARCHIVE-2');
    await waitFor(() => expect(listCalls()).toHaveLength(2));
    await t.findByText('archive-2.zip');
    expect(t.queryByText('src')).toBeNull();
    await fireEvent.changeText(t.getByTestId('files-search-input'), 'zzz');
    expect(await t.findByText('No results')).toBeTruthy();
    await fireEvent.press(t.getByTestId('files-search-cancel'));
    expect(t.queryByTestId('files-search-input')).toBeNull();
    expect(t.getByText('src')).toBeTruthy();
  });

  test('"…" menu: sort by name, flip order, show hidden — each refetches; checkmarks follow', async () => {
    const { mocks, listCalls } = spyMocks();
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
    await t.findByText('invoice-tool');
    await fireEvent.press(t.getByTestId('files-more-button'));
    await t.findByTestId('files-more-menu');
    expect(t.getByTestId('menu-item-sort-date').props.accessibilityState).toMatchObject({ checked: true });
    expect(t.getByText('Newest first')).toBeTruthy();
    await fireEvent.press(t.getByTestId('menu-item-sort-name'));
    expect(t.queryByTestId('files-more-menu')).toBeNull();
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ sort: 'name', order: 'asc' }));
    await waitFor(() => expect(t.getAllByTestId(/^entry-/)[3].props.testID).toBe('entry-demo-recording.mp4'));

    await fireEvent.press(t.getByTestId('files-more-button'));
    await fireEvent.press(await t.findByTestId('menu-item-sort-name'));
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ sort: 'name', order: 'desc' }));

    await fireEvent.press(t.getByTestId('files-more-button'));
    await fireEvent.press(await t.findByTestId('menu-item-hidden'));
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ showHidden: 'true' }));
    await t.findByText('desktop.ini');
    expect(t.getByLabelText(/desktop\.ini, .*hidden/)).toBeTruthy();
  });

  test('menu closes from the backdrop', async () => {
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks: filesMocks });
    await fireEvent.press(t.getByTestId('files-more-button'));
    await t.findByTestId('files-more-menu');
    await fireEvent.press(t.getByTestId('files-more-menu-backdrop', { includeHiddenElements: true }));
    expect(t.queryByTestId('files-more-menu')).toBeNull();
  });

  test('copy path → clipboard + toast; clipboard failure → error toast', async () => {
    const success = jest.spyOn(toast, 'success');
    const error = jest.spyOn(toast, 'error');
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks: filesMocks });
    await t.findByText('invoice-tool');
    await fireEvent.press(t.getByTestId('files-more-button'));
    await fireEvent.press(await t.findByTestId('menu-item-copy-path'));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(PROJECTS);
    expect(success).toHaveBeenCalledWith('Path copied');
    (Clipboard.setStringAsync as jest.Mock).mockRejectedValueOnce(new Error('no'));
    await fireEvent.press(t.getByTestId('files-more-button'));
    await fireEvent.press(await t.findByTestId('menu-item-copy-path'));
    expect(error).toHaveBeenCalled();
  });

  test('title menu lists the folders above and jumps back to one', async () => {
    expoRouter.__navState.current = {
      index: 2,
      routes: [
        { name: 'index', params: {} },
        { name: 'index', params: { path: 'D:\\' } },
        { name: 'index', params: { path: 'D:\\Projects\\invoice-tool' } },
      ],
    };
    const t = await renderWithApp(<FolderScreen path={'D:\\Projects\\invoice-tool'} />, { mocks: filesMocks });
    await fireEvent.press(t.getByLabelText('invoice-tool, menu'));
    await t.findByTestId('files-title-menu');
    expect(t.getByText('This PC')).toBeTruthy();
    await fireEvent.press(t.getByTestId('menu-item-up-D:\\'));
    expect(router.dismiss).toHaveBeenCalledWith(1);
    await fireEvent.press(t.getByLabelText('invoice-tool, menu'));
    await fireEvent.press(await t.findByTestId('menu-item-up-D:\\Projects'));
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/files', params: { path: 'D:\\Projects' } });
  });

  test('access denied → "No access" (no retry)', async () => {
    const t = await renderWithApp(<FolderScreen path={'D:\\System Volume Information'} />, { mocks: filesMocks });
    await t.findByText('No access');
    expect(t.queryByTestId('retry-button')).toBeNull();
    expect(t.getByText('System Volume Inf…')).toBeTruthy();
  });

  test('not found → explains, retry; drive not responding → server message + retry', async () => {
    const t = await renderWithApp(<FolderScreen path={'D:\\Gone'} />, { mocks: filesMocks });
    await t.findByText('Folder not found');
    expect(t.getByTestId('retry-button')).toBeTruthy();
    const z = await renderWithApp(<FolderScreen path={'Z:\\Share'} />, { mocks: filesMocks });
    await z.findByText('Drive Z: is not responding');
  });

  test('network error then retry shows the rows', async () => {
    let fail = true;
    const mocks: MockHandlers = {
      ...filesMocks,
      'GET /api/files/list': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return mockList(req.query);
      },
    };
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
    await t.findByTestId('files-error');
    fail = false;
    await fireEvent.press(t.getByTestId('retry-button'));
    await t.findByText('invoice-tool');
  });

  test('empty folder offers to show hidden files', async () => {
    const mocks: MockHandlers = { 'GET /api/files/list': (req) => ({ path: req.query.path, parent: 'D:\\', items: [], nextCursor: null, total: 0 }) };
    const t = await renderWithApp(<FolderScreen path={'D:\\Empty'} />, { mocks });
    await t.findByText('This folder is empty');
    await fireEvent.press(t.getByText('Show hidden files'));
    await waitFor(() => expect(t.queryByText('Show hidden files')).toBeNull());
  });

  test('files.uploaded for this folder refreshes it live (other folders are ignored)', async () => {
    let extra = false;
    const mocks: MockHandlers = {
      ...filesMocks,
      'GET /api/files/list': (req) => {
        const r = mockList(req.query);
        if (!extra || req.query.limit === '1') return r;
        const item = { name: 'IMG_0001.jpg', path: 'D:\\Projects\\IMG_0001.jpg', type: 'file', size: 2_000_000, modifiedAt: new Date().toISOString(), ext: 'jpg', hidden: false };
        return { ...r, items: [...r.items, item], total: r.total + 1 };
      },
    };
    const t = await renderWithApp(
      <>
        <FilesLayout />
        <FolderScreen path={PROJECTS} />
      </>,
      { mocks },
    );
    await t.findByText('invoice-tool');
    extra = true;
    await act(async () => t.events.emit('files.uploaded', { dir: 'D:\\Elsewhere', name: 'x.jpg' }));
    expect(t.queryByText('IMG_0001.jpg')).toBeNull();
    await act(async () => t.events.emit('files.uploaded', { dir: 'd:\\projects', name: 'IMG_0001.jpg' }));
    await t.findByText('IMG_0001.jpg', {}, { timeout: LIVE_REFRESH_MS + 1500 });
    await act(async () => t.events.emit('files.uploaded', null));
  });

  test('a burst of files.uploaded (one per saved file) refreshes the folder once, after the burst', async () => {
    jest.useFakeTimers();
    try {
      const { mocks, listCalls } = spyMocks();
      const t = await renderWithApp(
        <>
          <FilesLayout />
          <FolderScreen path={PROJECTS} />
        </>,
        { mocks },
      );
      await t.findByText('invoice-tool');
      expect(listCalls()).toHaveLength(1);
      for (let i = 0; i < 20; i++) {
        await act(async () => t.events.emit('files.uploaded', { dir: PROJECTS, name: `IMG_${i}.jpg` }));
        await act(async () => jest.advanceTimersByTime(300));
      }
      expect(listCalls()).toHaveLength(1);
      await act(async () => jest.advanceTimersByTime(LIVE_REFRESH_MS));
      await waitFor(() => expect(listCalls()).toHaveLength(2));
      t.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  test('while our own upload goes into the folder, its slow per-file events trigger no scans (the end refreshes once)', async () => {
    jest.useFakeTimers();
    let finish: (v: unknown) => void = () => {};
    const sending = { upload: jest.fn(() => new Promise((r) => (finish = r))) } as unknown as ApiClient;
    try {
      const { mocks, listCalls } = spyMocks();
      const t = await renderWithApp(
        <>
          <FilesLayout />
          <FolderScreen path={PROJECTS} />
        </>,
        { mocks },
      );
      await t.findByText('invoice-tool');
      expect(listCalls()).toHaveLength(1);
      const file = { uri: 'file:///cache/a.jpg', name: 'a.jpg', type: 'image/jpeg', size: 1, media: 'image' as const };
      let done!: Promise<unknown>;
      await act(async () => {
        done = startUpload(sending, [file], 'd:\\projects');
      });
      // One photo every 4 s over a slow relay: far apart enough that coalescing alone would scan after each one.
      for (let i = 0; i < 5; i++) {
        await act(async () => t.events.emit('files.uploaded', { dir: PROJECTS, name: `IMG_${i}.jpg` }));
        await act(async () => jest.advanceTimersByTime(LIVE_REFRESH_MS * 2 + 1000));
      }
      expect(listCalls()).toHaveLength(1);
      // Once our upload is over, events for the folder refresh it again.
      await act(async () => {
        finish({ dir: PROJECTS, items: [] });
        await done;
      });
      await act(async () => t.events.emit('files.uploaded', { dir: PROJECTS, name: 'late.jpg' }));
      await act(async () => jest.advanceTimersByTime(LIVE_REFRESH_MS));
      await waitFor(() => expect(listCalls()).toHaveLength(2));
      t.unmount();
    } finally {
      resetUploads();
      jest.useRealTimers();
    }
  });

  test('screens do not subscribe to uploads themselves (the stack layout does, once)', async () => {
    const { mocks, listCalls } = spyMocks();
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
    await t.findByText('invoice-tool');
    await act(async () => t.events.emit('files.uploaded', { dir: PROJECTS, name: 'x.jpg' }));
    expect(listCalls()).toHaveLength(1);
  });

  test('pull to refresh refetches', async () => {
    const { mocks, listCalls } = spyMocks();
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
    await t.findByText('invoice-tool');
    const list = listOf(t);
    await act(async () => list.props.refreshControl.props.onRefresh());
    expect(listCalls()).toHaveLength(2);
  });

  test('coming back to the screen refetches only when stale', async () => {
    const { mocks, listCalls } = spyMocks();
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
    await t.findByText('invoice-tool');
    const effect = expoRouter.useFocusEffect.mock.calls.at(-1)![0] as () => void;
    await act(async () => effect()); // first focus: skipped
    await act(async () => effect()); // fresh: nothing
    expect(listCalls()).toHaveLength(1);
    await act(async () => t.queryClient.invalidateQueries({ queryKey: ['files', 'list'], refetchType: 'none' }));
    await act(async () => effect());
    await waitFor(() => expect(listCalls()).toHaveLength(2));
  });
});

/** A folder with `n` subfolders (dir-00 …); every count says 5. Records which folders were counted. */
function bigFolderMocks(n: number) {
  const counted: string[] = [];
  const at = new Date().toISOString();
  const mocks: MockHandlers = {
    ...filesMocks,
    'GET /api/files/list': (req) => {
      if (req.query.limit === '1') {
        counted.push(req.query.path);
        return { path: req.query.path, parent: 'D:\\Big', items: [], nextCursor: null, total: 5 };
      }
      const items = Array.from({ length: n }, (_, i) => {
        const name = `dir-${String(i).padStart(2, '0')}`;
        return { name, path: `D:\\Big\\${name}`, type: 'dir', size: null, modifiedAt: at, ext: '', hidden: false };
      });
      return { path: 'D:\\Big', parent: 'D:\\', items, nextCursor: null, total: n };
    },
  };
  return { mocks, counted };
}

/** A folder screen in the stack: `stacked.bump()` re-renders it (e.g. after its focus changed). */
const stacked = { bump: () => {} };
function Stacked({ path }: { path: string }) {
  const [, setN] = useState(0);
  // Hand the re-render trigger to the test after commit (not during render). setN is stable, so once is enough.
  useEffect(() => {
    stacked.bump = () => setN((n) => n + 1);
  }, []);
  return <FolderScreen path={path} />;
}

/** The list of a folder screen (its props reach the host scroll view), to report what is on screen. */
const flatListOf = (t: { getByTestId: (id: string) => unknown }) =>
  findHosts(t.getByTestId('files-folder'), (n) => typeof n.props.onViewableItemsChanged === 'function' && Array.isArray(n.props.data))[0];

describe('Folder · load limits and failures', () => {
  test('counts only rows on screen, two at a time; rows that leave the screen drop their waiting count', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { mocks: base, counted } = bigFolderMocks(40);
    const mocks: MockHandlers = {
      ...base,
      'GET /api/files/list': async (req) => {
        const r = base['GET /api/files/list'](req);
        if (req.query.limit === '1') await gate;
        return r;
      },
    };
    const t = await renderWithApp(<FolderScreen path={'D:\\Big'} />, { mocks });
    await t.findByText('dir-00');
    // first screenful asked for, but only 2 scans at once on the PC
    await waitFor(() => expect(counted).toHaveLength(2));
    const state = (i: number) => t.queryClient.getQueryState(['files', 'count', `d:\\big\\dir-${String(i).padStart(2, '0')}`, false]);
    expect(state(5)?.fetchStatus).toBe('fetching'); // waiting in the queue
    expect(state(14)).toBeUndefined(); // beyond the first screenful: not asked
    const list = flatListOf(t);
    const token = (i: number) => ({ item: list.props.data[i], key: list.props.data[i].path, index: i, isViewable: true });
    // the user scrolled: only rows 0, 1 and 9 are on screen now
    await act(async () => list.props.onViewableItemsChanged({ viewableItems: [0, 1, 9].map(token), changed: [] }));
    await waitFor(() => expect(state(5)?.fetchStatus).toBe('idle'));
    await act(async () => release());
    await waitFor(() => expect(t.getAllByText('5 items')).toHaveLength(3));
    expect([...counted].sort()).toEqual(['D:\\Big\\dir-00', 'D:\\Big\\dir-01', 'D:\\Big\\dir-09']);
  });

  test('a screen that is not focused (a parent folder under the open one) lists and counts nothing until focused', async () => {
    expoRouter.useIsFocused.mockReturnValue(false);
    try {
      const { mocks: base, counted } = bigFolderMocks(40);
      const listed: string[] = [];
      const mocks: MockHandlers = {
        ...base,
        'GET /api/files/list': (req) => {
          if (req.query.limit !== '1') listed.push(req.query.path);
          return base['GET /api/files/list'](req);
        },
      };
      const t = await renderWithApp(<Stacked path={'D:\\Big'} />, { mocks });
      await act(async () => new Promise((r) => setTimeout(r, 50)));
      expect(listed).toHaveLength(0);
      expect(counted).toHaveLength(0);
      expoRouter.useIsFocused.mockReturnValue(true);
      await act(async () => stacked.bump());
      await t.findByText('dir-00');
      expect(listed).toEqual(['D:\\Big']);
      await waitFor(() => expect(counted.length).toBeGreaterThan(0));
    } finally {
      expoRouter.useIsFocused.mockReturnValue(true);
    }
  });

  test('a sort change while stacked under the open folder rescans nothing there; it loads its new sort on focus', async () => {
    const { mocks, listCalls } = spyMocks();
    const t = await renderWithApp(<Stacked path={PROJECTS} />, { mocks });
    await t.findByText('invoice-tool');
    expect(listCalls()).toHaveLength(1);
    expoRouter.useIsFocused.mockReturnValue(false);
    try {
      await act(async () => stacked.bump()); // a subfolder was opened on top
      await act(async () => setListPrefs({ sort: 'size', order: 'desc' })); // …and the sort changed there
      await act(async () => setListPrefs({ showHidden: true }));
      await act(async () => new Promise((r) => setTimeout(r, 50)));
      expect(listCalls()).toHaveLength(1);
      expect(t.getByText('invoice-tool')).toBeTruthy(); // still the old rows, no skeleton
      expect(t.queryByTestId('skeleton')).toBeNull();
    } finally {
      expoRouter.useIsFocused.mockReturnValue(true);
    }
    await act(async () => stacked.bump()); // back to this folder
    await waitFor(() => expect(listCalls()).toHaveLength(2));
    expect(listCalls()[1]).toMatchObject({ path: PROJECTS, sort: 'size', order: 'desc', showHidden: 'true' });
    await t.findByText('desktop.ini');
  });

  test('a new sort keeps the rows on screen until it arrives and never pages with the old sort’s cursor', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const calls: Record<string, string>[] = [];
    const mocks: MockHandlers = {
      ...filesMocks,
      'GET /api/files/list': async (req) => {
        if (req.query.limit === '1') return mockList(req.query);
        calls.push(req.query);
        if (req.query.sort === 'name') await gate;
        return mockList(req.query); // throws invalid_cursor for a cursor of another sort
      },
    };
    const t = await renderWithApp(<FolderScreen path={'C:\\Users\\me\\Downloads'} />, { mocks });
    await t.findByText('src');
    expect(calls).toHaveLength(1);
    await act(async () => setListPrefs({ sort: 'name', order: 'asc' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(t.queryByTestId('skeleton')).toBeNull();
    expect(t.getByText('src')).toBeTruthy();
    // reaching the end (or searching) while the old rows show doesn't ask for the old sort's next page
    await act(async () => listOf(t).props.onEndReached());
    await fireEvent.press(t.getByTestId('files-search-button'));
    await fireEvent.changeText(t.getByTestId('files-search-input'), 'zzz');
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(calls).toHaveLength(2);
    expect(calls[1].cursor).toBeUndefined();
    await act(async () => release());
    // the new sort arrived: paging (here: the search loading the rest) uses the new sort's cursor
    await waitFor(() => expect(calls.length).toBeGreaterThan(2));
    expect(calls[2]).toMatchObject({ sort: 'name', order: 'asc', cursor: expect.stringMatching(/^name:asc:/) });
    expect(t.queryByTestId('files-page-error')).toBeNull();
  });

  test('a folder beyond the first 30 just says "Folder" and is never counted', async () => {
    const entry = { name: 'late', path: 'D:\\Big\\late', type: 'dir' as const, size: null, modifiedAt: new Date().toISOString(), ext: '', hidden: false };
    const { mocks, counted } = bigFolderMocks(1);
    const t = await renderWithApp(<EntryRow entry={entry} showHidden={false} onPress={jest.fn()} count={null} />, { mocks });
    expect(t.getByText('Folder')).toBeTruthy();
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(counted).toHaveLength(0);
  });

  test('a failed next page is not retried in a loop: footer "Couldn’t load more" + Try again (also while searching)', async () => {
    let fail = true;
    const calls: Record<string, string>[] = [];
    const mocks: MockHandlers = {
      ...filesMocks,
      'GET /api/files/list': (req) => {
        if (req.query.limit !== '1') calls.push(req.query);
        if (req.query.cursor && fail) throw new ApiError(404, 'not_found', 'Not found: C:\\Users\\me\\Downloads');
        return mockList(req.query);
      },
    };
    const t = await renderWithApp(<FolderScreen path={'C:\\Users\\me\\Downloads'} />, { mocks });
    await t.findByText('src');
    await fireEvent.press(t.getByTestId('files-search-button'));
    await fireEvent.changeText(t.getByTestId('files-search-input'), 'zzz');
    await t.findByTestId('files-page-error');
    expect(t.getByText('Couldn’t load more')).toBeTruthy();
    await act(async () => new Promise((r) => setTimeout(r, 100)));
    expect(calls).toHaveLength(2); // first page + one failed page — no loop
    expect(t.getByText('No results')).toBeTruthy();
    // scrolling to the end doesn't hammer it either
    await act(async () => listOf(t).props.onEndReached());
    expect(calls).toHaveLength(2);
    // VoiceOver reaches "Try again" as its own button (not swallowed by the notice)
    expect(reachableByVoiceOver(t.getByRole('button', { name: 'Try again' }))).toBe(true);
    expect(t.getByRole('alert', { name: /^Couldn’t load more\. / })).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(t.queryByTestId('files-page-error')).toBeNull());
    expect(calls).toHaveLength(3);
  });

  test('search in a big folder says "Searching…" while more pages load, not "No results"', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const mocks: MockHandlers = {
      ...filesMocks,
      'GET /api/files/list': async (req) => {
        if (req.query.cursor) await gate;
        return mockList(req.query);
      },
    };
    const t = await renderWithApp(<FolderScreen path={'C:\\Users\\me\\Downloads'} />, { mocks });
    await t.findByText('src');
    await fireEvent.press(t.getByTestId('files-search-button'));
    await fireEvent.changeText(t.getByTestId('files-search-input'), 'zzz');
    expect(await t.findByText('Searching…')).toBeTruthy();
    expect(t.queryByText('No results')).toBeNull();
    await act(async () => release());
    expect(await t.findByText('No results')).toBeTruthy();
    expect(t.queryByText('Searching…')).toBeNull();
  });

  test('a failed refresh keeps the rows and says so; Try again recovers', async () => {
    let fail = false;
    const mocks: MockHandlers = {
      ...filesMocks,
      'GET /api/files/list': (req) => {
        if (fail && req.query.limit !== '1') throw new ApiError(0, 'network', 'offline');
        return mockList(req.query);
      },
    };
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
    await t.findByText('invoice-tool');
    fail = true;
    await act(async () => listOf(t).props.refreshControl.props.onRefresh());
    await t.findByTestId('files-refresh-error');
    expect(t.getByText('Couldn’t refresh')).toBeTruthy();
    expect(t.getByText(/Can’t reach LAPTOP/)).toBeTruthy();
    expect(t.getByText('invoice-tool')).toBeTruthy();
    expect(t.getByRole('alert', { name: /^Couldn’t refresh\. Can’t reach LAPTOP/ })).toBeTruthy();
    expect(reachableByVoiceOver(t.getByRole('button', { name: 'Try again' }))).toBe(true);
    fail = false;
    await fireEvent.press(t.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(t.queryByTestId('files-refresh-error')).toBeNull());
    expect(t.getByText('invoice-tool')).toBeTruthy();
  });

  test('This PC: a failed refresh keeps the drives and says so', async () => {
    let fail = false;
    const mocks: MockHandlers = {
      'GET /api/files/roots': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return filesMocks['GET /api/files/roots'](req);
      },
    };
    const t = await renderWithApp(<RootsScreen />, { mocks });
    await t.findByText('Desktop');
    fail = true;
    const scroll = findHosts(t.getByTestId('files-roots'), (n) => !!n.props.refreshControl)[0];
    await act(async () => scroll.props.refreshControl.props.onRefresh());
    await t.findByTestId('files-refresh-error');
    expect(t.getByText('Desktop')).toBeTruthy();
    expect(t.queryByTestId('files-error')).toBeNull();
  });

  test('long paths keep the end in the caption: drive + last folders', async () => {
    const deep = 'D:\\Projects\\invoice-tool\\src\\very-long-folder-name-here';
    const mocks: MockHandlers = { 'GET /api/files/list': () => ({ path: deep, parent: 'D:\\Projects\\invoice-tool\\src', items: [], nextCursor: null, total: 0 }) };
    const t = await renderWithApp(<FolderScreen path={deep} />, { mocks });
    await t.findByText('This folder is empty');
    expect(t.getByText('D:\\…\\src\\very-long-folder-name-here')).toBeTruthy();
  });

  test('hidden rows say "Hidden" at full text contrast; only the icon tile is dimmed', async () => {
    setListPrefs({ showHidden: true });
    const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks: filesMocks });
    await t.findByText('desktop.ini');
    expect(t.getByText(/^282 B · .* · Hidden$/)).toBeTruthy();
    const row = t.getByTestId('entry-desktop.ini');
    const dimmed = findHosts(row, (n) => JSON.stringify(n.props.style ?? '').includes('"opacity":0.5'));
    expect(dimmed).toHaveLength(1);
    expect(JSON.stringify(row.props.style)).not.toContain('opacity');
  });
});

describe('FilesScreen / FileScreen / routes', () => {
  test('no path → This PC, a path → the folder', async () => {
    const a = await renderWithApp(<FilesScreen />, { mocks: filesMocks });
    expect(a.getByTestId('files-roots')).toBeTruthy();
    const b = await renderWithApp(<FilesScreen path={[PROJECTS]} />, { mocks: filesMocks });
    expect(b.getByTestId('files-folder')).toBeTruthy();
  });

  test('file details: kind, size, location; back', async () => {
    const t = await renderWithApp(<FileScreen path={'D:\\Projects\\invoice-2026-12.pdf'} />, { mocks: filesMocks });
    await t.findByText('PDF document');
    expect(t.getByText('2.4 MB')).toBeTruthy();
    // The folder: mono caption under the title + the "Where" row.
    expect(t.getAllByText(PROJECTS)).toHaveLength(2);
    expect(t.getByLabelText(`Where: ${PROJECTS}`)).toBeTruthy();
    await fireEvent.press(t.getByTestId('file-back'));
    expect(router.back).toHaveBeenCalled();
  });

  test('file details: long names are shortened in the title, shown in full below; pull shows the spinner', async () => {
    const long = 'invoice-2026-12-final-signed.pdf';
    let release: () => void = () => {};
    let calls = 0;
    const mocks: MockHandlers = {
      'GET /api/files/stat': async () => {
        calls++;
        if (calls > 1) await new Promise<void>((r) => (release = r));
        return { name: long, path: `D:\\Projects\\${long}`, type: 'file', size: 2_400_000, modifiedAt: new Date().toISOString(), createdAt: new Date().toISOString(), ext: 'pdf', hidden: false, parent: PROJECTS };
      },
    };
    const t = await renderWithApp(<FileScreen path={`D:\\Projects\\${long}`} />, { mocks });
    await t.findByText(long);
    expect(t.getByText('invoice-2…igned.pdf')).toBeTruthy();
    const refreshing = () => findHosts(t.getByTestId('file-screen'), (n) => !!n.props.refreshControl)[0].props.refreshControl.props;
    await act(async () => {
      refreshing().onRefresh();
    });
    await waitFor(() => expect(refreshing().refreshing).toBe(true));
    await act(async () => release());
    await waitFor(() => expect(refreshing().refreshing).toBe(false));
  });

  test('file details: error states say why in words (not found / no access / PC unreachable)', async () => {
    const t = await renderWithApp(<FileScreen path={'D:\\Projects\\missing.txt'} />, { mocks: filesMocks });
    await t.findByTestId('file-error');
    expect(t.getByText('File not found')).toBeTruthy();
    expect(t.getByText('It may have been moved or deleted on the PC.')).toBeTruthy();
    expect(t.queryByText(/Not found: /)).toBeNull();
    expect(t.getByTestId('retry-button')).toBeTruthy();

    const denied: MockHandlers = {
      'GET /api/files/stat': () => {
        throw new ApiError(403, 'access_denied', 'Access denied: C:\\pagefile.sys');
      },
    };
    const d = await renderWithApp(<FileScreen path={'C:\\pagefile.sys'} />, { mocks: denied });
    await d.findByTestId('file-error');
    expect(d.getByText('No access')).toBeTruthy();
    expect(d.getByText('Windows doesn’t allow reading this file.')).toBeTruthy();
    expect(d.queryByTestId('retry-button')).toBeNull();

    const offline: MockHandlers = {
      'GET /api/files/stat': () => {
        throw new ApiError(0, 'network', 'offline');
      },
    };
    const o = await renderWithApp(<FileScreen path={'D:\\Projects\\notes.txt'} />, { mocks: offline });
    await o.findByTestId('file-error');
    expect(o.getByText('Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.')).toBeTruthy();
    expect(o.getByTestId('retry-button')).toBeTruthy();
  });

  test('file details: a failed refresh keeps the details and says "Couldn’t refresh"', async () => {
    let fail = false;
    const mocks: MockHandlers = {
      'GET /api/files/stat': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return mockStat(req.query.path);
      },
    };
    const t = await renderWithApp(<FileScreen path={'D:\\Projects\\notes.txt'} />, { mocks });
    await t.findByTestId('file-open');
    expect(t.queryByTestId('file-refresh-error')).toBeNull();
    fail = true;
    const refresh = findHosts(t.getByTestId('file-screen'), (n) => !!n.props.refreshControl)[0].props.refreshControl.props;
    await act(async () => refresh.onRefresh());
    await t.findByTestId('file-refresh-error');
    expect(t.getByText('Couldn’t refresh')).toBeTruthy();
    expect(t.getByTestId('file-open')).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByTestId('file-refresh-error-retry'));
    await waitFor(() => expect(t.queryByTestId('file-refresh-error')).toBeNull());
  });

  test('route files read the path param', async () => {
    expoRouter.useLocalSearchParams.mockReturnValue({ path: PROJECTS });
    const a = await renderWithApp(<FilesRoute />, { mocks: filesMocks });
    expect(a.getByTestId('files-folder')).toBeTruthy();
    expoRouter.useLocalSearchParams.mockReturnValue({ path: 'D:\\Projects\\notes.txt' });
    const b = await renderWithApp(<FileRoute />, { mocks: filesMocks });
    expect(b.getByTestId('file-screen')).toBeTruthy();
    expoRouter.useLocalSearchParams.mockReturnValue({});
    const c = await renderWithApp(<FileRoute />, { mocks: filesMocks });
    expect(c.getByTestId('files-roots')).toBeTruthy();
  });
});

test('prefs are shared: a sort chosen elsewhere applies to a newly opened folder', async () => {
  setListPrefs({ sort: 'size', order: 'desc' });
  const { mocks, listCalls } = spyMocks();
  const t = await renderWithApp(<FolderScreen path={PROJECTS} />, { mocks });
  await t.findByText('invoice-tool');
  expect(listCalls()[0]).toMatchObject({ sort: 'size', order: 'desc' });
});
