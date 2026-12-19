import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { ApiError } from '@/shared/api';
import type { MockHandlers, MockRequest } from '@/shared/mock';
import { renderWithApp } from '@/shared/testing';
import { toast, ToastHost } from '@/core/ui';
import { mediaKeys } from './keys';
import { mediaMocks, mockLibrary, mockPlayback } from './mocks';
import type { MediaItem } from './types';
import { ViewerScreen } from './ViewerScreen';
import { AUTO_HIDE_MS } from './viewer/VideoPage';

// react-native-gesture-handler's own jest setup (the app's jest config doesn't load it): no native module.
jest.mock('react-native-gesture-handler/lib/module/RNGestureHandlerModule', () => jest.requireActual('react-native-gesture-handler/lib/module/mocks/module'));
jest.mock('react-native-gesture-handler/lib/module/v3/detectors/HostGestureDetector', () => jest.requireActual('react-native-gesture-handler/lib/module/mocks/hostDetector'));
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
}));
jest.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    exists = true;
    create = jest.fn();
    delete = jest.fn(() => {
      this.exists = false;
    });
    constructor(...parts: unknown[]) {
      this.uri = parts.map(String).join('/');
    }
  }
  class File {
    uri: string;
    exists = true;
    delete = jest.fn(() => {
      this.exists = false;
    });
    constructor(_dir: unknown, name: string) {
      this.uri = `file:///cache/media-downloads/${name}`;
      File.created.push(this);
    }
    static created: File[] = [];
    static downloadFileAsync = jest.fn(async (_url: string, dest: unknown) => dest);
  }
  return { Directory, File, Paths: { cache: 'file:///cache' } };
});
/** The download targets the viewer created (to check they're cleaned up). */
const downloads = (): { uri: string; delete: jest.Mock }[] => (File as unknown as { created: { uri: string; delete: jest.Mock }[] }).created;
const download = File.downloadFileAsync as unknown as jest.Mock;
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => undefined) }));

/** A stand-in for expo-video's player: records calls, emits the events the viewer listens to. */
jest.mock('expo-video', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  class FakePlayer {
    source: unknown;
    playing = false;
    status = 'loading';
    currentTime = 0;
    duration = 0;
    loop = true;
    timeUpdateEventInterval = 0;
    listeners: Record<string, Set<(p: unknown) => void>> = {};
    released = false;
    constructor(source: unknown) {
      this.source = source;
    }
    play = jest.fn(() => {
      this.playing = true;
      this.emit('playingChange', { isPlaying: true });
    });
    pause = jest.fn(() => {
      this.playing = false;
      this.emit('playingChange', { isPlaying: false });
    });
    replay = jest.fn(() => {
      this.currentTime = 0;
    });
    addListener(name: string, fn: (p: unknown) => void) {
      (this.listeners[name] ??= new Set()).add(fn);
      return { remove: () => this.listeners[name].delete(fn) };
    }
    emit(name: string, payload?: unknown) {
      for (const fn of [...(this.listeners[name] ?? [])]) fn(payload);
    }
  }
  const players: FakePlayer[] = [];
  return {
    __players: players,
    useVideoPlayer: (source: unknown, setup?: (p: FakePlayer) => void) => {
      const ref = React.useRef(null);
      if (!ref.current) {
        ref.current = new FakePlayer(source);
        players.push(ref.current);
        setup?.(ref.current);
      }
      return ref.current;
    },
    VideoView: (props: { testID?: string; onFirstFrameRender?: () => void }) => {
      // Fake player: fire onFirstFrameRender once on mount, like the native view.
      const onFirstFrame = React.useEffectEvent(() => props.onFirstFrameRender?.());
      React.useEffect(() => {
        onFirstFrame();
      }, []);
      return <View testID={props.testID} />;
    },
    VideoAirPlayButton: () => <View testID="airplay-native" />,
  };
});

type Fake = {
  source: { uri: string; headers: Record<string, string>; contentType: string };
  currentTime: number;
  duration: number;
  play: jest.Mock;
  pause: jest.Mock;
  replay: jest.Mock;
  loop: boolean;
  timeUpdateEventInterval: number;
  emit(name: string, payload?: unknown): void;
};
const players: Fake[] = jest.requireMock('expo-video').__players;
const lastPlayer = () => players[players.length - 1];

const LIB = mockLibrary();
const photo = LIB[0]; // IMG_2041.HEIC (Norway 2026)
const sunset = LIB[1]; // city-sunset.mov 0:42, 4K HEVC
const nextPhoto = LIB[2];

const params = useLocalSearchParams as jest.Mock;

const clients: QueryClient[] = [];
async function open(id: string, opts: { mocks?: MockHandlers; prime?: boolean; extra?: Record<string, string> } = {}) {
  params.mockReturnValue({ id, ...opts.extra });
  const t = await renderWithApp(
    <>
      <ViewerScreen />
      <ToastHost overlay={false} />
    </>,
    { mocks: opts.mocks ?? mediaMocks },
  );
  clients.push(t.queryClient);
  return t;
}

/** Like the gallery does on tap: the item is in the cache before the viewer mounts. */
function Primed({ item, children }: { item: MediaItem; children: ReactNode }) {
  const qc = useQueryClient();
  // Once, on the first render (before the children read the cache).
  useState(() => qc.setQueryData(mediaKeys.item(item.id), item));
  return children;
}

function spy(key: string, base: MockHandlers = mediaMocks) {
  const calls: MockRequest[] = [];
  const fn = jest.fn((req: MockRequest) => {
    calls.push(req);
    return base[key](req);
  });
  return { mocks: { ...base, [key]: fn }, calls, fn };
}

const width = 750; // jest window width

/** Is the top chrome (and the video transport, when present) shown? */
function chromeShown(t: Awaited<ReturnType<typeof open>>): boolean {
  // Hidden chrome is also hidden from VoiceOver, so it has to be looked up with includeHiddenElements.
  return t.getByTestId('media-viewer-chrome', { includeHiddenElements: true }).props.pointerEvents !== 'none';
}

async function scrollTo(t: Awaited<ReturnType<typeof open>>, page: number) {
  // The list needs its viewport size to render the cells around the new position.
  await fireEvent(t.getByTestId('media-pager'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height: 1334 } } });
  await fireEvent(t.getByTestId('media-pager'), 'contentSizeChange', width * t.getByTestId('media-pager').props.data.length, 1334);
  return fireEvent.scroll(t.getByTestId('media-pager'), {
    nativeEvent: {
      contentOffset: { x: page * width, y: 0 },
      contentSize: { width: width * 200, height: 1334 },
      layoutMeasurement: { width, height: 1334 },
      zoomScale: 1,
    },
  });
}

beforeEach(() => {
  players.length = 0;
  downloads().length = 0;
  delete process.env.EXPO_PUBLIC_MOCK;
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
  toast.dismiss();
  for (const c of clients.splice(0)) c.clear();
});

describe('video player', () => {
  test('design: title capsule "city-sunset.mov · LAPTOP · 4K HEVC", glass controls, plays the direct stream with auth headers', async () => {
    const { mocks, calls } = spy('GET /api/media/items/:id/play');
    const t = await open(sunset.id, { mocks });
    await waitFor(() => expect(players).toHaveLength(1));
    expect(calls[0].query).toEqual({ info: 'true' });

    const title = t.getByTestId('media-viewer-title');
    expect(within(title).getByText('city-sunset.mov')).toBeTruthy();
    expect(within(title).getByText('LAPTOP · 4K HEVC')).toBeTruthy();
    expect(t.getByLabelText('Close')).toBeTruthy();
    expect(t.getByLabelText('Save to iPhone')).toBeTruthy();
    expect(t.getByTestId('media-viewer-airplay')).toBeTruthy();

    const p = lastPlayer();
    expect(p.source).toEqual({ uri: `mock:///api/media/items/${sunset.id}/play`, headers: {}, contentType: 'auto' });
    expect(p.play).toHaveBeenCalled();
    expect(p.loop).toBe(false);
    expect(p.timeUpdateEventInterval).toBe(0.25);
    expect(t.getByTestId('media-video-view')).toBeTruthy();
    expect(t.getByTestId(`media-ambient`)).toBeTruthy();

    await act(async () => {
      p.duration = 42;
      p.emit('statusChange', { status: 'readyToPlay' });
      p.emit('timeUpdate', { currentTime: 12.3 });
    });
    expect(t.getByTestId('media-time-current').props.children).toBe('0:12');
    expect(t.getByTestId('media-time-remaining').props.children).toBe('−0:30');
    expect(t.getByLabelText('Pause')).toBeTruthy();
    expect(t.getByLabelText('Playback position').props.accessibilityValue).toMatchObject({ min: 0, max: 42, now: 12 });
  });

  test('transport: pause / play, ±10 s, replay after the end, scrubber accessibility actions', async () => {
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    const p = lastPlayer();
    await act(async () => {
      p.duration = 42;
      p.emit('statusChange', { status: 'readyToPlay' });
      p.emit('timeUpdate', { currentTime: 20 });
    });

    await fireEvent.press(t.getByLabelText('Pause'));
    expect(p.pause).toHaveBeenCalled();
    expect(t.getByLabelText('Play')).toBeTruthy();

    await fireEvent.press(t.getByLabelText('Forward 10 seconds'));
    expect(p.currentTime).toBe(30);
    await fireEvent.press(t.getByLabelText('Back 10 seconds'));
    expect(p.currentTime).toBe(20);
    await fireEvent.press(t.getByLabelText('Back 10 seconds'));
    await fireEvent.press(t.getByLabelText('Back 10 seconds'));
    expect(p.currentTime).toBe(0);

    await fireEvent(t.getByLabelText('Playback position'), 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    expect(p.currentTime).toBe(10);

    await act(async () => p.emit('playToEnd'));
    expect(t.getByLabelText('Play again')).toBeTruthy();
    p.play.mockClear();
    await fireEvent.press(t.getByLabelText('Play again'));
    expect(p.replay).toHaveBeenCalled();
    expect(p.play).toHaveBeenCalled();
  });

  test('two quick taps on Forward 10 s (before a re-render) move 20 s, not 10 s', async () => {
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    const p = lastPlayer();
    await act(async () => {
      p.duration = 42;
      p.emit('statusChange', { status: 'readyToPlay' });
      p.emit('timeUpdate', { currentTime: 5 });
    });
    const forward = t.getByLabelText('Forward 10 seconds');
    // Both presses land on the same rendered button, i.e. before the first seek re-renders the controls.
    await act(async () => {
      void fireEvent.press(forward);
      void fireEvent.press(forward);
    });
    expect(p.currentTime).toBe(25);
    await waitFor(() => expect(t.getByTestId('media-time-current').props.children).toBe('0:25'));
  });

  test('HLS: the playlist URL is played as HLS; while the PC prepares it a spinner says so', async () => {
    let release: (v: unknown) => void = () => undefined;
    const mocks: MockHandlers = {
      ...mediaMocks,
      'GET /api/media/items/:id/play': () =>
        new Promise((r) => {
          release = r;
        }),
    };
    const t = await open(sunset.id, { mocks });
    expect(await t.findByTestId('media-video-preparing')).toBeTruthy();
    expect(t.getByText('Preparing video…')).toBeTruthy();
    expect(players).toHaveLength(0);

    const hls = { ...mockPlayback(sunset), mode: 'hls', device: 'gpu', url: `/api/media/items/${sunset.id}/hls/v1/index.m3u8` };
    await act(async () => release(hls));
    await waitFor(() => expect(players).toHaveLength(1));
    expect(lastPlayer().source).toEqual({ uri: `mock:///api/media/items/${sunset.id}/hls/v1/index.m3u8`, headers: {}, contentType: 'hls' });
  });

  test('the PC can’t stream it → calm error with Try again', async () => {
    let fail = true;
    const mocks: MockHandlers = {
      ...mediaMocks,
      'GET /api/media/items/:id/play': (req) => {
        if (fail) throw new ApiError(422, 'video_unreadable', 'This video file could not be read');
        return mediaMocks['GET /api/media/items/:id/play'](req);
      },
    };
    const t = await open(sunset.id, { mocks });
    expect(await t.findByText('Can’t play this video')).toBeTruthy();
    expect(t.getByText('The file couldn’t be read. It may be damaged or still being written.')).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByText('Try again'));
    await waitFor(() => expect(players).toHaveLength(1));
    expect(t.queryByText('Can’t play this video')).toBeNull();
  });

  test('player error (e.g. the file changed) → message + Try again rebuilds the player', async () => {
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    await act(async () => lastPlayer().emit('statusChange', { status: 'error', error: { message: 'The video changed on the PC since it was opened, open it again' } }));
    expect(t.getByText('Can’t play this video')).toBeTruthy();
    expect(t.getByText('The video changed on the PC since it was opened, open it again')).toBeTruthy();
    await fireEvent.press(t.getByText('Try again'));
    await waitFor(() => expect(players).toHaveLength(2));
  });

  test('controls auto-hide while playing, come back on tap and when paused', async () => {
    jest.useFakeTimers();
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    const p = lastPlayer();
    await act(async () => {
      p.duration = 42;
      p.emit('statusChange', { status: 'readyToPlay' });
    });
    expect(t.getByTestId('media-transport')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(AUTO_HIDE_MS + 50);
    });
    expect(chromeShown(t)).toBe(false);
    expect(t.getByTestId('media-transport-wrap', { includeHiddenElements: true }).props.pointerEvents).toBe('none');

    await fireEvent.press(t.getByTestId('media-video-surface-tap'));
    expect(t.getByLabelText('Close')).toBeTruthy();
    expect(chromeShown(t)).toBe(true);

    // paused → stays visible
    await act(async () => p.pause());
    await act(async () => {
      jest.advanceTimersByTime(AUTO_HIDE_MS * 2);
    });
    expect(chromeShown(t)).toBe(true);
  });

  test('mock mode: no real video — the poster and a simulated clock (design: 0:12 · −0:30, playing)', async () => {
    process.env.EXPO_PUBLIC_MOCK = '1';
    const t = await open(sunset.id);
    expect(await t.findByTestId('media-transport')).toBeTruthy();
    expect(players).toHaveLength(0);
    expect(t.queryByTestId('media-video-view')).toBeNull();
    expect(t.getByTestId('media-time-current').props.children).toBe('0:12');
    expect(t.getByTestId('media-time-remaining').props.children).toBe('−0:30');
    expect(t.getByLabelText('Pause')).toBeTruthy();
    await fireEvent.press(t.getByLabelText('Pause'));
    expect(t.getByLabelText('Play')).toBeTruthy();
    const poster = t.getByTestId(`media-poster-${sunset.id}`);
    expect([poster.props.source].flat()[0]).toMatchObject({ uri: expect.stringContaining('poster=1') });
  });
});

describe('photo viewer', () => {
  test('shows the original with auth headers over the thumbnail, caption "LAPTOP · 12 MP HEIC", date + folder', async () => {
    const t = await open(photo.id);
    const img = await t.findByTestId(`media-original-${photo.id}`);
    // versioned like the thumbnail (a photo re-saved on the PC keeps its id): the file version keys the image cache
    expect([img.props.source].flat()[0]).toEqual({ uri: expect.stringMatching(new RegExp(`^mock:///api/media/items/${photo.id}/original\\?v=.+`)), headers: {} });
    expect([img.props.placeholder].flat()[0]).toEqual({ uri: expect.stringContaining(`/api/media/items/${photo.id}/thumb?size=512`), headers: {} });
    expect(within(t.getByTestId('media-viewer-title')).getByText('IMG_2041.HEIC')).toBeTruthy();
    expect(within(t.getByTestId('media-viewer-title')).getByText('LAPTOP · 12 MP HEIC')).toBeTruthy();
    expect(within(t.getByTestId('media-photo-info')).getByText('Norway 2026')).toBeTruthy();
    expect(within(t.getByTestId('media-photo-info')).getByText(/^Today · \d\d:\d\d$/)).toBeTruthy();
    expect(t.queryByTestId('media-viewer-airplay')).toBeNull();
    expect(t.getByTestId(`media-photo-loading-${photo.id}`)).toBeTruthy();
    await act(async () => img.props.onLoad?.({ nativeEvent: {} }));
    expect(t.queryByTestId(`media-photo-loading-${photo.id}`)).toBeNull();
    // iPhone: pinch-zoom scroll view up to 4×
    expect(t.getByTestId(`media-zoom-${photo.id}`).props.maximumZoomScale).toBe(4);
  });

  test('original fails to load → Try again reloads it', async () => {
    const t = await open(photo.id);
    const img = await t.findByTestId(`media-original-${photo.id}`);
    await act(async () => img.props.onError?.({ error: 'boom', nativeEvent: { error: 'boom' } }));
    expect(t.getByText('Couldn’t load this photo')).toBeTruthy();
    await fireEvent.press(t.getByText('Try again'));
    expect(t.queryByText('Couldn’t load this photo')).toBeNull();
    expect(t.getByTestId(`media-original-${photo.id}`)).toBeTruthy();
  });

  test('single tap toggles the chrome (after the double-tap window)', async () => {
    const t = await open(photo.id);
    await t.findByTestId(`media-original-${photo.id}`);
    jest.useFakeTimers();
    await fireEvent.press(t.getByLabelText(`Photo, ${photo.name}`), { nativeEvent: { locationX: 10, locationY: 10 } });
    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    expect(chromeShown(t)).toBe(false);
  });
});

describe('swiping and loading', () => {
  test('swipe to the next item: the title follows; only the video on screen plays', async () => {
    const { mocks, calls } = spy('GET /api/media/items/:id/play');
    const t = await open(photo.id, { mocks });
    await t.findByTestId(`media-original-${photo.id}`);
    await waitFor(() => expect(t.getByTestId('media-pager').props.data.length).toBeGreaterThan(3));
    expect(calls).toHaveLength(0);

    await scrollTo(t, 1);
    expect(within(t.getByTestId('media-viewer-title')).getByText('city-sunset.mov')).toBeTruthy();
    await waitFor(() => expect(players).toHaveLength(1));
    expect(calls.map((c) => c.params.id)).toEqual([sunset.id]);

    await scrollTo(t, 2);
    expect(within(t.getByTestId('media-viewer-title')).getByText(nextPhoto.name)).toBeTruthy();
  });

  test('the gallery filter is kept: ?type=video swipes through videos only', async () => {
    const { mocks, calls } = spy('GET /api/media/items');
    const t = await open(sunset.id, { mocks, extra: { type: 'video' } });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls[0].query).toMatchObject({ type: 'video' });
    await waitFor(() => expect(t.getByTestId('media-pager').props.data.every((i: MediaItem) => i.type === 'video')).toBe(true));
  });

  test('near the end of the loaded list the next gallery page loads', async () => {
    const { mocks, calls } = spy('GET /api/media/items');
    const t = await open(photo.id, { mocks });
    await waitFor(() => expect(t.getByTestId('media-pager').props.data.length).toBe(120));
    await scrollTo(t, 118);
    await waitFor(() => expect(calls.some((c) => c.query.cursor === '120')).toBe(true));
  });

  test('opened item not in the gallery list: looks only two pages further, never walks the whole library', async () => {
    let served = 0;
    const others = mockLibrary().filter((i) => i.id !== sunset.id);
    const { mocks, calls } = spy('GET /api/media/items', {
      ...mediaMocks,
      // An endless library that never contains the opened item.
      'GET /api/media/items': () => {
        const page = others.slice(0, 120).map((i) => ({ ...i, id: (served++).toString(16).padStart(32, '0') }));
        return { items: page, nextCursor: String(served) };
      },
    });
    const t = await open(sunset.id, { mocks });
    await waitFor(() => expect(calls).toHaveLength(3));
    await act(async () => new Promise((r) => setTimeout(r, 150)));
    expect(calls).toHaveLength(3); // the first page + 2 look-ahead pages, then it stops
    expect(t.getByTestId('media-pager').props.data).toHaveLength(1);
    expect(within(t.getByTestId('media-viewer-title')).getByText('city-sunset.mov')).toBeTruthy();
  });

  test('a list refresh that adds items at the top keeps the same item on screen', async () => {
    const t = await open(sunset.id);
    await waitFor(() => expect(t.getByTestId('media-pager').props.data.length).toBe(120));
    const key = mediaKeys.items('all', null);
    const fresh = { ...photo, id: 'f'.repeat(32), name: 'brand-new.jpg' };
    await act(async () => {
      t.queryClient.setQueryData(key, (old: { pages: { items: MediaItem[] }[] } | undefined) =>
        old ? { ...old, pages: [{ ...old.pages[0], items: [fresh, ...old.pages[0].items] }, ...old.pages.slice(1)] } : old,
      );
    });
    expect(within(t.getByTestId('media-viewer-title')).getByText('city-sunset.mov')).toBeTruthy();
  });

  test('deep link without the gallery: fetches the item; spinner meanwhile', async () => {
    const { mocks, calls } = spy('GET /api/media/items/:id');
    const t = await open(photo.id, { mocks });
    expect(t.getByTestId('media-viewer-loading')).toBeTruthy();
    expect(await t.findByTestId(`media-original-${photo.id}`)).toBeTruthy();
    expect(calls[0].params.id).toBe(photo.id);
  });

  test('item primed by the gallery opens instantly (no item request needed)', async () => {
    const { mocks, calls } = spy('GET /api/media/items/:id', { ...mediaMocks, 'GET /api/media/items/:id': () => new Promise(() => undefined) });
    params.mockReturnValue({ id: photo.id });
    const t = await renderWithApp(
      <Primed item={photo}>
        <ViewerScreen />
      </Primed>,
      { mocks },
    );
    clients.push(t.queryClient);
    expect(t.queryByTestId('media-viewer-loading')).toBeNull();
    expect(await t.findByTestId(`media-original-${photo.id}`)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  test('gone item (404) → "This item is gone" + Close', async () => {
    const t = await open('0'.repeat(32));
    expect(await t.findByText('This item is gone')).toBeTruthy();
    await fireEvent.press(t.getByText('Close'));
    expect(router.back).toHaveBeenCalled();
  });

  test('network error → retry', async () => {
    let fail = true;
    const mocks: MockHandlers = {
      ...mediaMocks,
      'GET /api/media/items/:id': (req) => {
        if (fail) throw new ApiError(0, 'network', 'offline');
        return mediaMocks['GET /api/media/items/:id'](req);
      },
    };
    const t = await open(photo.id, { mocks });
    expect(await t.findByText('Couldn’t open this item')).toBeTruthy();
    expect(t.getByText('Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.')).toBeTruthy();
    fail = false;
    await fireEvent.press(t.getByText('Try again'));
    expect(await t.findByTestId(`media-original-${photo.id}`)).toBeTruthy();
  });

  test('live: media.index.updated re-checks the open item', async () => {
    const { mocks, calls } = spy('GET /api/media/items/:id');
    const t = await open(photo.id, { mocks });
    await t.findByTestId(`media-original-${photo.id}`);
    const before = calls.length;
    await act(async () => t.events.emit('media.index.updated', { count: 10 }));
    await waitFor(() => expect(calls.length).toBe(before + 1));
  });
});

describe('swipe down to close', () => {
  const pan = () => getByGestureTestId('media-dismiss-pan');

  test('a long or fast drag down closes the viewer; a short slow one springs back', async () => {
    const t = await open(photo.id);
    await t.findByTestId(`media-original-${photo.id}`);
    await act(async () => fireGestureHandler(pan(), [{ translationY: 0 }, { translationY: 30 }, { translationY: 50, velocityY: 200 }]));
    await act(async () => new Promise((r) => setTimeout(r, 250)));
    expect(router.back).not.toHaveBeenCalled();

    await act(async () => fireGestureHandler(pan(), [{ translationY: 0 }, { translationY: 60 }, { translationY: 70, velocityY: 1400 }]));
    await waitFor(() => expect(router.back).toHaveBeenCalledTimes(1));
  });

  test('starts only on a clear downward drag, gives sideways drags to the pager, and is off while zoomed', async () => {
    const t = await open(photo.id);
    await t.findByTestId(`media-original-${photo.id}`);
    const config = () => (pan() as unknown as { config: Record<string, unknown> }).config;
    expect(config()).toMatchObject({ enabled: true, activeOffsetYEnd: 12, failOffsetYStart: -12, failOffsetXStart: -12, failOffsetXEnd: 12 });

    await fireEvent.scroll(t.getByTestId(`media-zoom-${photo.id}`), { nativeEvent: { zoomScale: 2, contentOffset: { x: 0, y: 0 } } });
    expect(config().enabled).toBe(false);
    expect(t.getByTestId('media-pager').props.scrollEnabled).toBe(false);
  });

  test('stays off the video controls: a press on the scrubber or a transport button can’t start it, even drifting down', async () => {
    const screenHeight = 1334; // jest window height
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    const p = lastPlayer();
    await act(async () => {
      p.duration = 42;
      p.emit('statusChange', { status: 'readyToPlay' });
    });
    const slop = () => (pan() as unknown as { config: { hitSlop?: { bottom: number } | null } }).config.hitSlop;
    /** The lowest point (pt from the top) where a touch can still begin the dismiss pan. */
    const panReach = () => screenHeight + (slop()?.bottom ?? 0);

    // Before the pill is measured, an estimate of its height is already cut out.
    expect(slop()?.bottom).toBeLessThan(-(16 + 100));

    // Measured: the pill's top edge is at 1190 → the pan's area ends above it (with a guard band), so the scrubber,
    // the time labels and the transport buttons are all outside it. A drag that starts there never reaches the pan,
    // so the viewer neither slides nor closes while scrubbing.
    const pill = { x: 24, y: 1190, width: 702, height: 112 };
    await fireEvent(t.getByTestId('media-transport-wrap'), 'layout', { nativeEvent: { layout: pill } });
    expect(slop()).toEqual({ bottom: -(screenHeight - pill.y + 12) });
    expect(panReach()).toBeLessThan(pill.y);
    // The rest of the picture still closes it.
    await act(async () => fireGestureHandler(pan(), [{ translationY: 0 }, { translationY: 60 }, { translationY: 70, velocityY: 1400 }]));
    await waitFor(() => expect(router.back).toHaveBeenCalledTimes(1));
  });

  test('the controls cut-out is cleared (null, so the native side drops it) when the chrome hides, and photos use the whole screen', async () => {
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    const slop = () => (pan() as unknown as { config: { hitSlop?: { bottom: number } | null } }).config.hitSlop;
    expect(slop()?.bottom).toBeLessThan(0);
    await fireEvent.press(t.getByTestId('media-video-surface-tap'));
    expect(chromeShown(t)).toBe(false);
    expect(slop()).toBeNull();
    await fireEvent.press(t.getByTestId('media-video-surface-tap'));
    expect(slop()?.bottom).toBeLessThan(0);

    await t.unmount();
    await open(photo.id);
    expect(slop()).toBeNull();
  });
});

describe('top chrome', () => {
  test('VoiceOver: the escape gesture closes; a tap never hides the chrome (Close stays reachable)', async () => {
    const { AccessibilityInfo } = jest.requireActual<typeof import('react-native')>('react-native');
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    const t = await open(photo.id);
    await t.findByTestId(`media-original-${photo.id}`);
    jest.useFakeTimers();
    await fireEvent.press(t.getByLabelText(`Photo, ${photo.name}`), { nativeEvent: { locationX: 10, locationY: 10 } });
    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    expect(chromeShown(t)).toBe(true);
    jest.useRealTimers();
    await act(async () => t.getByTestId('media-viewer').props.onAccessibilityEscape());
    expect(router.back).toHaveBeenCalled();
  });

  test('Close goes back; without history it opens the gallery', async () => {
    const t = await open(photo.id);
    await t.findByTestId(`media-original-${photo.id}`);
    await fireEvent.press(t.getByLabelText('Close'));
    expect(router.back).toHaveBeenCalled();
    (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
    await fireEvent.press(t.getByLabelText('Close'));
    expect(router.replace).toHaveBeenCalledWith('/media');
  });

  test('Save downloads the original with auth headers and opens the share sheet', async () => {
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    await fireEvent.press(t.getByLabelText('Save to iPhone'));
    await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalled());
    expect(File.downloadFileAsync).toHaveBeenCalledWith(`mock:///api/media/items/${sunset.id}/original`, expect.anything(), {
      headers: {},
      idempotent: true,
      signal: expect.objectContaining({ aborted: false }),
      onProgress: expect.any(Function),
    });
    expect(Sharing.shareAsync).toHaveBeenCalledWith('file:///cache/media-downloads/city-sunset.mov', {
      mimeType: 'video/quicktime',
      UTI: 'com.apple.quicktime-movie',
      dialogTitle: 'city-sunset.mov',
    });
    // The downloaded copy is removed once the share sheet is done with it.
    await waitFor(() => expect(downloads()[0].delete).toHaveBeenCalled());
    expect(t.getByLabelText('Save to iPhone')).toBeTruthy();
  });

  test('Save shows download progress; tapping again cancels — no share sheet, no error, file removed', async () => {
    let signal: AbortSignal | undefined;
    download.mockImplementationOnce(
      (_url: string, _dest: unknown, opts: { signal: AbortSignal; onProgress: (p: { bytesWritten: number; totalBytes: number }) => void }) =>
        new Promise((_resolve, reject) => {
          signal = opts.signal;
          opts.onProgress({ bytesWritten: 0, totalBytes: -1 });
          opts.onProgress({ bytesWritten: 42, totalBytes: 100 });
          opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
        }),
    );
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    await fireEvent.press(t.getByLabelText('Save to iPhone'));
    expect(await t.findByText('42%')).toBeTruthy();
    const cancel = t.getByLabelText('Cancel saving');
    expect(cancel.props.accessibilityValue).toMatchObject({ now: 42, text: '42%' });

    await fireEvent.press(cancel);
    expect(signal?.aborted).toBe(true);
    expect(await t.findByLabelText('Save to iPhone')).toBeTruthy();
    expect(t.queryByTestId('toast')).toBeNull();
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    expect(downloads()[0].delete).toHaveBeenCalled();
  });

  test('closing the viewer mid-download cancels it: the share sheet never pops up over the gallery', async () => {
    let finish: () => void = () => undefined;
    let signal: AbortSignal | undefined;
    download.mockImplementationOnce(
      (_url: string, dest: unknown, opts: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          signal = opts.signal;
          finish = () => resolve(dest); // a download that completes anyway, right after the close
        }),
    );
    const t = await open(sunset.id);
    await waitFor(() => expect(players).toHaveLength(1));
    await fireEvent.press(t.getByLabelText('Save to iPhone'));
    await waitFor(() => expect(download).toHaveBeenCalled());
    await t.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => finish());
    await act(async () => undefined);
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    expect(downloads()[0].delete).toHaveBeenCalled();
  });

  test('Save failure → error toast', async () => {
    (File.downloadFileAsync as unknown as jest.Mock).mockRejectedValueOnce(new Error('UnableToDownload: 503'));
    const t = await open(photo.id);
    await t.findByTestId(`media-original-${photo.id}`);
    await fireEvent.press(t.getByLabelText('Save to iPhone'));
    const shown = await t.findByTestId('toast');
    expect(shown.props.accessibilityLabel).toBe('Couldn’t save to iPhone. UnableToDownload: 503');
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
  });
});

