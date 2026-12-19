import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/shared/api';
import type { MockHandlers, MockRequest } from '@/shared/mock';
import { renderWithApp } from '@/shared/testing';
import { toast } from '@/core/ui';
import { GalleryScreen } from './GalleryScreen';
import { mediaKeys } from './keys';
import { mediaMocks, mockFolders, mockLibrary } from './mocks';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useLocalSearchParams: jest.fn(() => ({})) }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

const LIB = mockLibrary();
const first = LIB[0];
const sunset = LIB[1];

/** mediaMocks with a spy on GET /api/media/items (records every query). */
function spied(overrides: MockHandlers = {}) {
  const calls: MockRequest['query'][] = [];
  const items = jest.fn((req: MockRequest) => {
    calls.push(req.query);
    return (overrides['GET /api/media/items'] ?? mediaMocks['GET /api/media/items'])(req);
  });
  return { mocks: { ...mediaMocks, ...overrides, 'GET /api/media/items': items }, calls, items };
}

/** renderWithApp + remember the QueryClient, so afterEach can clear it (mutations keep a 5-min GC timer otherwise). */
const clients: QueryClient[] = [];
async function renderApp(...args: Parameters<typeof renderWithApp>) {
  const t = await renderWithApp(...args);
  clients.push(t.queryClient);
  return t;
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  toast.dismiss();
  for (const c of clients.splice(0)) c.clear();
});

test('renders the design: title, segmented pill, day labels, tiles with frosted durations', async () => {
  const t = await renderApp(<GalleryScreen />, { mocks: mediaMocks });
  expect(t.getByRole('header', { name: 'Media' })).toBeTruthy();
  expect(t.getByRole('tab', { name: 'All', selected: true })).toBeTruthy();
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  expect(t.getByLabelText('Video, 0:42, city-sunset.mov')).toBeTruthy();
  expect(within(t.getByTestId(`media-duration-${sunset.id}`)).getByText('0:42')).toBeTruthy();
  // design: the top (today) block is unlabelled, older days carry the glass label
  const labels = t.getAllByTestId('media-date-label').map((n) => within(n).getByText(/./).props.children);
  expect(labels).toEqual(expect.arrayContaining(['Yesterday']));
  expect(labels).not.toContain('Today');
  expect(t.getByLabelText('Settings')).toBeTruthy();
  expect(t.getByLabelText('Folders')).toBeTruthy();
});

test('thumbnails come from /thumb with size + version via api.media (auth headers)', async () => {
  const t = await renderApp(<GalleryScreen />, { mocks: mediaMocks });
  const img = await t.findByTestId(`media-thumb-${first.id}`);
  const v = /v=([^&]+)/.exec(first.thumbUrl)?.[1];
  const src = [img.props.source].flat()[0];
  expect(src).toEqual({ uri: `mock:///api/media/items/${first.id}/thumb?size=512&v=${v}`, headers: {} });
});

test('shows a skeleton while loading', async () => {
  const t = await renderApp(<GalleryScreen />, { mocks: { ...mediaMocks, 'GET /api/media/items': () => new Promise(() => undefined) } });
  expect(t.getByTestId('media-skeleton')).toBeTruthy();
});

test('Photos / Videos refetch with ?type= and show only that type', async () => {
  const { mocks, calls } = spied();
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  expect(calls[0]).toMatchObject({ type: 'all', limit: '120' });
  await fireEvent.press(t.getByRole('tab', { name: 'Videos' }));
  await t.findByLabelText('Today. Video, 0:42, city-sunset.mov');
  expect(calls.at(-1)).toMatchObject({ type: 'video' });
  expect(t.queryByLabelText(`Today. Photo, ${first.name}`)).toBeNull();
  expect(t.getByRole('tab', { name: 'Videos', selected: true })).toBeTruthy();
});

test('tap a tile → /media/<id> with the current filter, and primes the item cache for the viewer', async () => {
  const { mocks, calls } = spied();
  const t = await renderApp(<GalleryScreen />, { mocks });
  await fireEvent.press(await t.findByLabelText('Video, 0:42, city-sunset.mov'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/media/[id]', params: { id: sunset.id } });
  expect(t.queryClient.getQueryData(mediaKeys.item(sunset.id))).toMatchObject({ name: 'city-sunset.mov' });

  await fireEvent.press(t.getByRole('tab', { name: 'Photos' }));
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ type: 'photo' }));
  await waitFor(() => expect(t.queryByTestId('media-skeleton')).toBeNull());
  await fireEvent.press(await t.findByLabelText(`Today. Photo, ${first.name}`));
  expect(router.push).toHaveBeenLastCalledWith({ pathname: '/media/[id]', params: { id: first.id, type: 'photo' } });
});

test('infinite scroll: reaching the end loads the next page with the cursor', async () => {
  const { mocks, calls } = spied();
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  await act(async () => {
    t.getByTestId('media-grid').props.onEndReached?.({ distanceFromEnd: 10 });
  });
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]).toMatchObject({ cursor: '120' });
  // no third page
  await act(async () => {
    t.getByTestId('media-grid').props.onEndReached?.({ distanceFromEnd: 10 });
  });
  expect(calls).toHaveLength(2);
});

test('a failed next page shows "Try again", which retries', async () => {
  let fail = true;
  const { mocks, calls } = spied({
    'GET /api/media/items': (req) => {
      if (req.query.cursor && fail) throw new ApiError(0, 'network', 'offline');
      return mediaMocks['GET /api/media/items'](req);
    },
  });
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  await act(async () => {
    t.getByTestId('media-grid').props.onEndReached?.({ distanceFromEnd: 10 });
  });
  const retry = await t.findByTestId('media-load-more-retry');
  fail = false;
  await fireEvent.press(retry);
  await waitFor(() => expect(t.queryByTestId('media-load-more-retry')).toBeNull());
  expect(calls.filter((q) => q.cursor === '120')).toHaveLength(2);
});

test('error state with retry', async () => {
  let fail = true;
  const t = await renderApp(<GalleryScreen />, {
    mocks: {
      ...mediaMocks,
      'GET /api/media/items': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return mediaMocks['GET /api/media/items'](req);
      },
    },
  });
  await t.findByText('Couldn’t load your media');
  expect(t.getByText(/Can’t reach LAPTOP/)).toBeTruthy();
  fail = false;
  await fireEvent.press(t.getByTestId('retry-button'));
  await t.findByLabelText(`Today. Photo, ${first.name}`);
});

test('empty library and empty filter states', async () => {
  const empty = { ...mediaMocks, 'GET /api/media/items': () => ({ items: [], nextCursor: null }) };
  const t = await renderApp(<GalleryScreen />, { mocks: empty });
  await t.findByText('No photos or videos yet');
  expect(t.getByText(/Pictures and Videos folders on LAPTOP/)).toBeTruthy();
  await fireEvent.press(t.getByRole('tab', { name: 'Videos' }));
  await t.findByText('No videos yet');
});

test('empty while the PC is indexing says so, with the indexing capsule', async () => {
  const t = await renderApp(<GalleryScreen />, {
    mocks: {
      ...mediaMocks,
      'GET /api/media/items': () => ({ items: [], nextCursor: null }),
      'GET /api/media/status': () => ({ ...(mediaMocks['GET /api/media/status']({} as MockRequest) as object), refreshing: true, count: 0 }),
    },
  });
  await t.findByText('Indexing your library');
  expect(t.getByTestId('media-indexing')).toBeTruthy();
  expect(t.getByText('Updating library on LAPTOP…')).toBeTruthy();
});

test('live: index progress shows the capsule; index updated hides it and refetches', async () => {
  const { mocks, calls } = spied();
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  await waitFor(() => expect(t.queryClient.getQueryData(mediaKeys.status)).toBeTruthy());
  expect(t.queryByTestId('media-indexing')).toBeNull();

  await act(() => t.events.emit('media.index.progress', { probed: 120, total: 480, count: 900 }));
  expect(t.getByText('Indexing new files')).toBeTruthy();
  expect(t.getByText('120 of 480')).toBeTruthy();
  expect(t.getByTestId('media-indexing').props.accessibilityValue).toEqual({ min: 0, max: 100, now: 25 });

  const before = calls.length;
  await act(() => t.events.emit('media.index.updated', { count: 901, added: 1 }));
  await waitFor(() => expect(calls.length).toBeGreaterThan(before));
  expect(t.queryByTestId('media-indexing')).toBeNull();
});

test('live: a deep-scrolled gallery refetches only the first page on index updated and keeps the rest', async () => {
  const { mocks, calls } = spied();
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  await act(async () => {
    t.getByTestId('media-grid').props.onEndReached?.({ distanceFromEnd: 10 });
  });
  await waitFor(() => expect(calls).toHaveLength(2));
  const key = mediaKeys.items('all', null);
  await waitFor(() => expect((t.queryClient.getQueryData(key) as { pages: unknown[] }).pages).toHaveLength(2));

  await act(() => t.events.emit('media.index.updated', { count: 901, added: 1 }));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2]?.cursor).toBeUndefined();
  await act(async () => undefined);
  expect(calls).toHaveLength(3);
  expect((t.queryClient.getQueryData(key) as { pages: unknown[] }).pages).toHaveLength(2);
});

test('live: a refresh that ends without an updated event clears the stale progress and refreshes the grid', async () => {
  let refreshing = true;
  const statusMock = (req: MockRequest) => ({ ...(mediaMocks['GET /api/media/status'](req) as object), refreshing });
  const { mocks, calls } = spied({ 'GET /api/media/status': statusMock });
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  await t.findByText('Updating library on LAPTOP…');
  await act(() => t.events.emit('media.index.progress', { probed: 120, total: 480, count: 900 }));
  expect(t.getByText('120 of 480')).toBeTruthy();

  // the PC's refresh failed / timed out: no media.index.updated, the status poll reports refreshing:false
  refreshing = false;
  const before = calls.length;
  await act(() => t.queryClient.refetchQueries({ queryKey: mediaKeys.status }));
  await waitFor(() => expect(t.queryByTestId('media-indexing')).toBeNull());
  await waitFor(() => expect(calls.length).toBeGreaterThan(before));

  // next rescan starts: no stale "120 of 480"
  refreshing = true;
  await act(() => t.queryClient.refetchQueries({ queryKey: mediaKeys.status }));
  await t.findByText('Updating library on LAPTOP…');
  expect(t.queryByText('120 of 480')).toBeNull();
});

test('folders sheet: pick a folder → filtered by ?folder=, chip shows it, ✕ clears', async () => {
  const { mocks, calls } = spied();
  const trips = mockFolders().find((f) => f.name === 'Norway 2026')!;
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);

  await fireEvent.press(t.getByTestId('media-folders-button'));
  await t.findByText('Folders');
  expect(t.getByText('All photos & videos')).toBeTruthy();
  const row = await t.findByTestId('media-folder-Norway 2026');
  expect(within(row).getByText(/photo/)).toBeTruthy();
  expect(t.getByTestId('media-library-status').props.children).toMatch(/items · updated 4m ago/);
  await fireEvent.press(row);

  await waitFor(() => expect(calls.at(-1)).toMatchObject({ folder: trips.path }));
  expect(t.queryByText('All photos & videos')).toBeNull();
  expect(t.getByLabelText('Folder: Norway 2026')).toBeTruthy();
  expect(t.getByLabelText('Folders, showing Norway 2026')).toBeTruthy();

  await fireEvent.press(t.getByTestId('media-folder-clear'));
  await waitFor(() => expect(t.queryByTestId('media-folder-chip')).toBeNull());
  expect(calls.at(-1)?.folder).toBeUndefined();
});

test('folders sheet: rescan posts /api/media/refresh, shows the capsule and a toast', async () => {
  const refresh = jest.fn(() => ({ status: 'started' }));
  const info = jest.spyOn(toast, 'info');
  const t = await renderApp(<GalleryScreen />, { mocks: { ...mediaMocks, 'POST /api/media/refresh': refresh } });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  await fireEvent.press(t.getByTestId('media-folders-button'));
  await t.findByTestId('media-folder-Norway 2026');
  await fireEvent.press(t.getByTestId('media-rescan'));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  await t.findByTestId('media-indexing');
  expect(info).toHaveBeenCalledWith('Rescanning folders', 'New photos and videos on LAPTOP will appear shortly.');
  expect(t.getByTestId('media-library-status').props.children).toBe('Updating library on LAPTOP…');
});

test('folders sheet: rescan failure → error toast; folder list failure → retry', async () => {
  let failFolders = true;
  const error = jest.spyOn(toast, 'error');
  const t = await renderApp(<GalleryScreen />, {
    mocks: {
      ...mediaMocks,
      'POST /api/media/refresh': () => {
        throw new ApiError(500, 'internal_error', 'Internal error');
      },
      'GET /api/media/folders': () => {
        if (failFolders) throw new ApiError(0, 'network', 'offline');
        return mediaMocks['GET /api/media/folders']({} as MockRequest);
      },
    },
  });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  await fireEvent.press(t.getByTestId('media-folders-button'));
  await t.findByText('Couldn’t load folders');
  await fireEvent.press(t.getByTestId('media-rescan'));
  await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t rescan', 'Internal error'));
  failFolders = false;
  await fireEvent.press(t.getByTestId('retry-button'));
  await t.findByTestId('media-folder-Norway 2026');
  await fireEvent.press(t.getByTestId('sheet-close'));
  await waitFor(() => expect(t.queryByText('All photos & videos')).toBeNull());
});

test('route param ?folder= opens on that folder; a folder no longer in the gallery offers "show all"', async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ folder: 'D:\\Gone\\Old Trip' });
  const { mocks, calls } = spied();
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByText('Folder not in the gallery');
  expect(calls[0]).toMatchObject({ folder: 'D:\\Gone\\Old Trip' });
  expect(t.getByLabelText('Folder: Old Trip')).toBeTruthy();
  await fireEvent.press(t.getByText('Show all photos & videos'));
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
});

test('a malformed folder param (400 invalid_path) also offers "show all"', async () => {
  (useLocalSearchParams as jest.Mock).mockReturnValue({ folder: 'not a path' });
  const t = await renderApp(<GalleryScreen />, {
    mocks: {
      ...mediaMocks,
      'GET /api/media/items': (req) => {
        if (req.query.folder) throw new ApiError(400, 'invalid_path', 'Invalid path');
        return mediaMocks['GET /api/media/items'](req);
      },
    },
  });
  await t.findByText('Folder not in the gallery');
  expect(t.queryByText('Couldn’t load your media')).toBeNull();
  await fireEvent.press(t.getByText('Show all photos & videos'));
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
});

test('pull to refresh that fails with rows on screen shows an error toast and keeps the grid', async () => {
  let fail = false;
  const error = jest.spyOn(toast, 'error');
  const { mocks } = spied({
    'GET /api/media/items': (req) => {
      if (fail) throw new ApiError(0, 'network', 'offline');
      return mediaMocks['GET /api/media/items'](req);
    },
  });
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  fail = true;
  await act(async () => {
    await t.getByTestId('media-grid').props.refreshControl.props.onRefresh();
  });
  expect(error).toHaveBeenCalledWith('Couldn’t refresh', expect.stringMatching(/LAPTOP/));
  expect(t.getByLabelText(`Today. Photo, ${first.name}`)).toBeTruthy();
  expect(screen.getByTestId('media-grid').props.refreshControl.props.refreshing).toBe(false);
});

test('pull to refresh refetches items and status', async () => {
  const status = jest.fn(mediaMocks['GET /api/media/status']);
  const { mocks, calls } = spied({ 'GET /api/media/status': status });
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  const before = calls.length;
  await act(async () => {
    await t.getByTestId('media-grid').props.refreshControl.props.onRefresh();
  });
  expect(calls.length).toBe(before + 1);
  expect(status).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('media-grid').props.refreshControl.props.refreshing).toBe(false);
});

test('pull to refresh on a deep-scrolled gallery makes one first-page request and keeps the loaded pages', async () => {
  let fail = false;
  const error = jest.spyOn(toast, 'error');
  const { mocks, calls } = spied({
    'GET /api/media/items': (req) => {
      if (fail && !req.query.cursor) throw new ApiError(0, 'network', 'offline');
      return mediaMocks['GET /api/media/items'](req);
    },
  });
  const t = await renderApp(<GalleryScreen />, { mocks });
  await t.findByLabelText(`Today. Photo, ${first.name}`);
  await act(async () => {
    t.getByTestId('media-grid').props.onEndReached?.({ distanceFromEnd: 10 });
  });
  const key = mediaKeys.items('all', null);
  await waitFor(() => expect((t.queryClient.getQueryData(key) as { pages: unknown[] }).pages).toHaveLength(2));
  expect(calls).toHaveLength(2);

  await act(async () => {
    await t.getByTestId('media-grid').props.refreshControl.props.onRefresh();
  });
  expect(calls).toHaveLength(3);
  expect(calls[2]?.cursor).toBeUndefined();
  expect((t.queryClient.getQueryData(key) as { pages: unknown[] }).pages).toHaveLength(2);
  expect(error).not.toHaveBeenCalled();
  expect(screen.getByTestId('media-grid').props.refreshControl.props.refreshing).toBe(false);

  // only that first-page request decides the toast
  fail = true;
  await act(async () => {
    await t.getByTestId('media-grid').props.refreshControl.props.onRefresh();
  });
  expect(calls).toHaveLength(4);
  expect(error).toHaveBeenCalledWith('Couldn’t refresh', expect.stringMatching(/LAPTOP/));
  expect(t.getByLabelText(`Today. Photo, ${first.name}`)).toBeTruthy();
  expect(screen.getByTestId('media-grid').props.refreshControl.props.refreshing).toBe(false);
});

test('live: index updated while a next page is loading keeps the new top items once that page lands', async () => {
  const big = Array.from({ length: 400 }, (_, i) => ({ ...LIB[i % LIB.length], id: `big-${i}`, name: `big-${i}.jpg` }));
  const fresh = { ...first, id: 'brand-new', name: 'brand-new.jpg' };
  let added = false;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const page = (cursor: string | undefined) => {
    const lib = added ? [fresh, ...big] : big;
    const start = Number(cursor ?? 0);
    return { items: lib.slice(start, start + 120), nextCursor: start + 120 < lib.length ? String(start + 120) : null };
  };
  const { mocks, calls } = spied({
    'GET /api/media/items': (req) => (req.query.cursor === '240' ? gate.then(() => page('240')) : page(req.query.cursor)),
  });
  const t = await renderApp(<GalleryScreen />, { mocks });
  const key = mediaKeys.items('all', null);
  const data = () => t.queryClient.getQueryData(key) as { pages: { items: { id: string }[] }[] };
  // Wait for the screen (not just the cache) to catch up before each onEndReached: the handler reads the rendered
  // hasNextPage/isFetchingNextPage, so calling a stale one is a no-op and made this test flaky.
  const rowCount = () => (t.getByTestId('media-grid').props.data as unknown[] | undefined)?.length ?? 0;
  await waitFor(() => expect(data()?.pages).toHaveLength(1));
  await waitFor(() => expect(rowCount()).toBeGreaterThan(0));
  const firstRows = rowCount();
  await act(async () => {
    t.getByTestId('media-grid').props.onEndReached?.({ distanceFromEnd: 10 });
  });
  await waitFor(() => expect(data().pages).toHaveLength(2));
  await waitFor(() => {
    expect(rowCount()).toBeGreaterThan(firstRows);
    expect(t.queryByTestId('media-loading-more')).toBeNull();
  });
  await act(async () => {
    t.getByTestId('media-grid').props.onEndReached?.({ distanceFromEnd: 10 });
  });
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ cursor: '240' }));

  // the PC indexed a new file while page 3 is still loading
  added = true;
  await act(() => t.events.emit('media.index.updated', { count: 401, added: 1 }));
  await waitFor(() => expect(calls).toHaveLength(4));
  expect(calls[3]?.cursor).toBeUndefined();

  await act(async () => {
    release();
    await gate;
  });
  await waitFor(() => expect(data().pages).toHaveLength(3));
  await waitFor(() => expect(data().pages[0].items[0].id).toBe('brand-new'));
  expect(calls).toHaveLength(4);
});
