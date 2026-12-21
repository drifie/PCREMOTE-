import { act, fireEvent } from '@testing-library/react-native';
import { router } from 'expo-router';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform, ScrollView } from 'react-native';
import { toast } from '@/core/ui';
import { clearRenderedClients, renderPc } from '../test-utils';
import { pcMocks } from '../mocks';
import { ScreenPeek } from './ScreenPeek';
import { forgetPeekView, recallPeekView } from './view-memory';

/** expo-image stand-in: a View that keeps the props so tests can read the source and fire onLoad/onError. */
jest.mock('expo-image', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Image: (props: Record<string, unknown>) => {
      mockUris.push((props.source as { uri: string }).uri);
      return createElement(View, { ...props, testID: props.testID });
    },
  };
});
const mockUris: string[] = [];

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) }, useIsFocused: () => true }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(() => Promise.resolve(true)), shareAsync: jest.fn(() => Promise.resolve()) }));
jest.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    create = jest.fn();
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');
      mockDirs.push(this);
    }
  }
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');
    }
    static downloadFileAsync = jest.fn(async (_url: string, dest: { uri: string }) => new File(dest.uri));
  }
  return { Directory, File, Paths: { cache: { uri: 'file:///cache' } } };
});
const mockDirs: { uri: string; create: jest.Mock }[] = [];

type R = Awaited<ReturnType<typeof renderPc>>;
const zoomTo = (ScrollView as unknown as { prototype: { scrollResponderZoomTo: jest.Mock } }).prototype.scrollResponderZoomTo;
const download = File.downloadFileAsync as unknown as jest.Mock;

let info: jest.SpyInstance;
let error: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-18T09:41:00Z') });
  mockUris.length = 0;
  mockDirs.length = 0;
  forgetPeekView();
  info = jest.spyOn(toast, 'info');
  error = jest.spyOn(toast, 'error');
});
afterEach(() => {
  toast.dismiss();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  clearRenderedClients();
  jest.useRealTimers();
});

async function renderPeek(opts: Parameters<typeof renderPc>[1] = {}, props: Parameters<typeof ScreenPeek>[0] = {}) {
  const t = await renderPc(<ScreenPeek {...props} />, { mocks: pcMocks, ...opts });
  await act(async () => fireEvent(t.getByTestId('peek-frame'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } } }));
  return t;
}
const img = (t: R) => t.getByTestId('peek-image');
const uri = (t: R) => img(t).props.source.uri as string;
const chip = (t: R) => t.getByTestId('peek-status');
async function load(t: R, width = 1600, height = 1000) {
  await act(async () => img(t).props.onLoad({ source: { width, height, url: 'x', mediaType: 'image/jpeg', isAnimated: false }, cacheType: 'none' }));
}
async function failFrame(t: R, error = 'Download marked as failed because of invalid response status code 409') {
  await act(async () => img(t).props.onError({ error }));
}
const advance = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
/** The last zoomToRect call, rounded (floating-point layout maths). */
function lastZoomRect() {
  const rect = zoomTo.mock.calls.at(-1)?.[0] as Record<string, number | boolean>;
  return Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 1000) / 1000 + 0 : v]));
}
const hidden = { includeHiddenElements: true };

test('renders the design: back, status chip, zoom chip, Refresh · Live · 5s · Save', async () => {
  const t = await renderPeek();
  expect(t.getByLabelText('Back')).toBeTruthy();
  expect(chip(t)).toHaveTextContent('Connecting…');
  expect(t.getByTestId('peek-zoom')).toHaveTextContent('1×');
  expect(t.getByText('Refresh')).toBeTruthy();
  expect(t.getByText('Live · 5s')).toBeTruthy();
  expect(t.getByText('Save')).toBeTruthy();
  expect(t.getByTestId('peek-loading')).toBeTruthy();
  expect(t.getByTestId('peek-live').props.accessibilityState).toMatchObject({ checked: true });
});

test('asks for a sharp, uncached frame (2560 px, q70, unique t) with the auth-ready media source', async () => {
  const t = await renderPeek();
  expect(uri(t)).toMatch(/^mock:\/\/\/api\/pc\/screen\?maxWidth=2560&quality=70&t=\d+$/);
  expect(img(t).props.cachePolicy).toBe('none');
  expect(img(t).props.contentFit).toBe('contain');
});

test('after a frame: "Live · just now", the age ticks, and the next frame comes 5 s after it arrived', async () => {
  const t = await renderPeek();
  await advance(1200); // the PC took 1.2 s to capture
  await load(t);
  expect(t.queryByTestId('peek-loading')).toBeNull();
  expect(chip(t)).toHaveTextContent('Live · just now');
  const first = uri(t);
  await advance(4000);
  expect(chip(t)).toHaveTextContent('Live · 4s ago');
  expect(uri(t)).toBe(first);
  await advance(1000);
  expect(uri(t)).not.toBe(first);
  expect(t.getByTestId('peek-frame-picture').props.accessibilityLabel).toBe('LAPTOP screen, live');
});

test('the 1 s clock re-renders only the status chip — not the screenshot or the zoom view', async () => {
  const t = await renderPeek();
  await load(t);
  const renders = mockUris.length;
  await advance(4000);
  expect(chip(t)).toHaveTextContent('Live · 4s ago');
  expect(mockUris.length).toBe(renders);
});

test('chrome text follows Dynamic Type only up to 1.3× (fixed-size glass)', async () => {
  const t = await renderPeek();
  for (const text of ['Connecting…', '1×', 'Refresh', 'Live · 5s', 'Save']) expect(t.getByText(text).props.maxFontSizeMultiplier).toBe(1.3);
});

test('never piles up captures: no new request while one is in flight; a stalled one times out after 30 s', async () => {
  const t = await renderPeek();
  const first = uri(t);
  await advance(29_000);
  expect(uri(t)).toBe(first);
  await advance(1_000);
  expect(t.getByTestId('peek-unavailable')).toBeTruthy();
  expect(chip(t)).toHaveTextContent('Unavailable');
  await advance(5_000);
  expect(uri(t)).not.toBe(first);
});

test('Live off → paused (no requests); on again with a stale frame → a frame right away', async () => {
  const t = await renderPeek();
  await load(t);
  await fireEvent.press(t.getByTestId('peek-live'));
  expect(t.getByTestId('peek-live').props.accessibilityState).toMatchObject({ checked: false });
  const paused = uri(t);
  await advance(60_000);
  expect(uri(t)).toBe(paused);
  expect(chip(t)).toHaveTextContent('Paused · 1m ago');
  await fireEvent.press(t.getByTestId('peek-live'));
  await advance(0);
  expect(uri(t)).not.toBe(paused);
});

test('Refresh asks for a frame now and spins until it arrives', async () => {
  const t = await renderPeek();
  await load(t);
  const before = uri(t);
  await advance(1000);
  await fireEvent.press(t.getByTestId('peek-refresh'));
  expect(uri(t)).not.toBe(before);
  expect(t.getByTestId('peek-refresh-busy')).toBeTruthy();
  await load(t);
  expect(t.queryByTestId('peek-refresh-busy')).toBeNull();
});

test('first frame fails → "Screen unavailable" with Try again; keeps retrying on its own', async () => {
  const t = await renderPeek();
  await failFrame(t);
  expect(t.getByText('Screen unavailable')).toBeTruthy();
  expect(t.getByText('LAPTOP may be locked or asleep. Trying again…')).toBeTruthy();
  const first = uri(t);
  await fireEvent.press(t.getByTestId('peek-retry'));
  expect(uri(t)).not.toBe(first);
  await load(t);
  expect(t.queryByTestId('peek-unavailable')).toBeNull();
});

test.each([
  ['Download marked as failed because of invalid response status code 429', 'LAPTOP is busy taking another screenshot. Trying again…'],
  ['Download marked as failed because of invalid response status code 500', 'LAPTOP couldn’t capture the screen. Trying again…'],
  ['The network connection was lost.', 'Couldn’t load LAPTOP’s screen. Trying again…'],
  ['The request timed out.', 'LAPTOP took too long to send the screen. Trying again…'],
])('first frame fails with %j → says why', async (error, text) => {
  const t = await renderPeek();
  await failFrame(t, error);
  expect(t.getByText(text)).toBeTruthy();
});

test('first frame stalls past 30 s → says it took too long (not "locked")', async () => {
  const t = await renderPeek();
  await advance(30_000);
  expect(t.getByText('LAPTOP took too long to send the screen. Trying again…')).toBeTruthy();
});

test('Live off → no "Trying again…" promise', async () => {
  const t = await renderPeek();
  await fireEvent.press(t.getByTestId('peek-live'));
  await failFrame(t);
  expect(t.getByText('LAPTOP may be locked or asleep.')).toBeTruthy();
});

test('offline → says the PC can’t be reached', async () => {
  const t = await renderPeek({ connection: { state: 'offline' } });
  await failFrame(t);
  expect(t.getByText('Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.')).toBeTruthy();
});

test('a later frame fails → keeps the last frame, "Not updating", backs off 5 s → 10 s', async () => {
  const t = await renderPeek();
  await load(t);
  await advance(5000);
  await failFrame(t);
  expect(chip(t)).toHaveTextContent('Not updating · 5s ago');
  expect(t.queryByTestId('peek-unavailable')).toBeNull();
  let current = uri(t);
  await advance(5000);
  expect(uri(t)).not.toBe(current);
  await failFrame(t);
  current = uri(t);
  await advance(9000);
  expect(uri(t)).toBe(current);
  await advance(1000);
  expect(uri(t)).not.toBe(current);
});

test('VoiceOver escape (two-finger Z) closes the modal', async () => {
  const t = await renderPeek();
  await act(async () => t.getByTestId('screen-peek').props.onAccessibilityEscape());
  expect(router.back).toHaveBeenCalled();
});

test('back closes the modal (or goes to the PC tab when opened from a link)', async () => {
  const t = await renderPeek();
  await fireEvent.press(t.getByLabelText('Back'));
  expect(router.back).toHaveBeenCalled();
  (router.canGoBack as jest.Mock).mockReturnValueOnce(false);
  await fireEvent.press(t.getByLabelText('Back'));
  expect(router.replace).toHaveBeenCalledWith('/pc');
});

describe('iOS — native UIScrollView zoom', () => {
  test('pinch zoom reported by the scroll view updates the chip and is remembered', async () => {
    const t = await renderPeek();
    await load(t);
    const scroll = t.getByTestId('peek-frame-scroll');
    expect(scroll.props.maximumZoomScale).toBe(6);
    expect(scroll.props.centerContent).toBe(true);
    await act(async () => fireEvent.scroll(scroll, { nativeEvent: { zoomScale: 1.62, contentOffset: { x: 120, y: 0 } } }));
    expect(t.getByTestId('peek-zoom')).toHaveTextContent('1.6×');
    expect(t.getByTestId('peek-zoom').props.accessibilityLabel).toBe('Zoom 1.6 times');
    expect(recallPeekView().zoom).toBeCloseTo(1.62);
  });

  test('zoom chip: zoomed → back to fit (animated zoomToRect of the whole picture)', async () => {
    const t = await renderPeek();
    await load(t);
    await act(async () => fireEvent.scroll(t.getByTestId('peek-frame-scroll'), { nativeEvent: { zoomScale: 2, contentOffset: { x: 0, y: 0 } } }));
    await fireEvent.press(t.getByTestId('peek-zoom'));
    expect(lastZoomRect()).toEqual({ x: 0, y: 125.625 - 437, width: 402, height: 874, animated: true });
  });

  test('opens on a route-param view once the frame size is known', async () => {
    const t = await renderPeek({}, { initialView: { zoom: 2, center: { x: 0.25, y: 0.5 } } });
    expect(zoomTo).not.toHaveBeenCalled();
    expect(t.getByTestId('peek-zoom')).toHaveTextContent('2×');
    await load(t);
    await advance(20);
    expect(zoomTo).toHaveBeenCalledTimes(1);
    expect(lastZoomRect()).toEqual({ x: 0, y: 125.625 - 218.5, width: 201, height: 437, animated: false });
  });
});

describe('transform zoom (web screenshots / Android)', () => {
  beforeEach(() => jest.replaceProperty(Platform, 'OS', 'android'));
  const transform = (t: R) => t.getByTestId('peek-frame-content').props.style.transform as Record<string, number>[];

  test('double tap zooms in on the spot, double tap again goes back to fit', async () => {
    const t = await renderPeek();
    await load(t);
    const picture = t.getByTestId('peek-frame-picture');
    const tap = { nativeEvent: { locationX: 100.5, locationY: 125 } };
    await fireEvent.press(picture, tap);
    await fireEvent.press(picture, tap);
    expect(transform(t)).toContainEqual({ scale: 2.5 });
    expect(t.getByTestId('peek-zoom')).toHaveTextContent('2.5×');
    await advance(300);
    await fireEvent.press(picture, tap);
    await fireEvent.press(picture, tap);
    expect(transform(t)).toContainEqual({ scale: 1 });
    // A double tap is not also a single tap: the controls stay.
    await advance(300);
    expect(t.getByTestId('peek-chrome-top').props.pointerEvents).toBe('box-none');
  });

  test('single tap hides the controls, another shows them', async () => {
    const t = await renderPeek();
    await load(t);
    await fireEvent.press(t.getByTestId('peek-frame-picture'));
    await advance(300);
    expect(t.getByTestId('peek-chrome-top', hidden).props.pointerEvents).toBe('none');
    expect(t.getByTestId('peek-chrome-bottom', hidden).props.accessibilityElementsHidden).toBe(true);
    expect(t.queryByText('Refresh')).toBeNull(); // gone for VoiceOver too
    await fireEvent.press(t.getByTestId('peek-frame-picture'));
    await advance(300);
    expect(t.getByTestId('peek-chrome-top').props.pointerEvents).toBe('box-none');
  });

  test('zoom chip zooms in at fit, out when zoomed', async () => {
    const t = await renderPeek();
    await fireEvent.press(t.getByTestId('peek-zoom'));
    expect(transform(t)).toContainEqual({ scale: 2.5 });
    await fireEvent.press(t.getByTestId('peek-zoom'));
    expect(transform(t)).toContainEqual({ scale: 1 });
  });

  test('reopening starts on the remembered view', async () => {
    const first = await renderPeek();
    await fireEvent.press(first.getByTestId('peek-zoom'));
    await first.unmount();
    const t = await renderPeek();
    expect(t.getByTestId('peek-zoom')).toHaveTextContent('2.5×');
  });
});

describe('Save', () => {
  test('downloads a fresh full-resolution capture and opens the share sheet', async () => {
    const t = await renderPeek();
    await fireEvent.press(t.getByTestId('peek-save'));
    await advance(0);
    expect(mockDirs[0].uri).toBe('file:///cache/pc-screen');
    expect(mockDirs[0].create).toHaveBeenCalledWith({ intermediates: true, overwrite: true });
    const [url, dest, options] = download.mock.calls[0];
    expect(url).toMatch(/^mock:\/\/\/api\/pc\/screen\?maxWidth=7680&quality=90&t=\d+$/);
    expect(dest.uri).toMatch(/^file:\/\/\/cache\/pc-screen\/LAPTOP-screen-2026-12-18-\d{6}\.jpg$/);
    expect(options).toEqual({ headers: {}, idempotent: true, signal: expect.any(Object) });
    expect(Sharing.shareAsync).toHaveBeenCalledWith(dest.uri, { mimeType: 'image/jpeg', UTI: 'public.jpeg', dialogTitle: 'Save screenshot' });
    expect(t.queryByTestId('peek-save-busy')).toBeNull();
  });

  test('a locked PC → error toast that says so; nothing shared', async () => {
    download.mockRejectedValueOnce(new Error('Unable to download file: 409'));
    const t = await renderPeek();
    await fireEvent.press(t.getByTestId('peek-save'));
    await advance(0);
    expect(error).toHaveBeenCalledWith('Couldn’t save the screen', 'LAPTOP’s screen is locked or asleep.');
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
  });

  test('share sheet failure is reported separately', async () => {
    (Sharing.shareAsync as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    const t = await renderPeek();
    await fireEvent.press(t.getByTestId('peek-save'));
    await advance(0);
    expect(error).toHaveBeenCalledWith('Couldn’t open the share sheet');
  });

  test('closing Screen Peek mid-save cancels the download and never opens the share sheet later', async () => {
    let finish!: (f: unknown) => void;
    let signal!: AbortSignal;
    download.mockImplementationOnce((_url: string, dest: { uri: string }, o: { signal: AbortSignal }) => {
      signal = o.signal;
      return new Promise((r) => (finish = () => r({ uri: dest.uri })));
    });
    const t = await renderPeek();
    await fireEvent.press(t.getByTestId('peek-save'));
    await advance(0);
    expect(download).toHaveBeenCalled();
    await t.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => finish(undefined));
    await advance(0);
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  test('a stalled capture is cancelled after 30 s with an error toast (no stuck spinner)', async () => {
    download.mockImplementationOnce(
      (_url: string, _dest: unknown, o: { signal: AbortSignal }) =>
        new Promise((_r, reject) => o.signal.addEventListener('abort', () => reject(new Error('AbortError')))),
    );
    const t = await renderPeek();
    await fireEvent.press(t.getByTestId('peek-save'));
    await advance(0);
    expect(t.getByTestId('peek-save-busy')).toBeTruthy();
    await advance(30_000);
    expect(error).toHaveBeenCalledWith('Couldn’t save the screen', 'LAPTOP took too long to send the screen. Try again.');
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    expect(t.queryByTestId('peek-save-busy')).toBeNull();
  });

  test('no sharing on this device → info toast, no download', async () => {
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    const t = await renderPeek();
    await fireEvent.press(t.getByTestId('peek-save'));
    await advance(0);
    expect(info).toHaveBeenCalledWith('Saving works in the iPhone app');
    expect(download).not.toHaveBeenCalled();
  });

  test('a second tap while saving is ignored', async () => {
    let finish: (f: unknown) => void = () => undefined;
    download.mockImplementationOnce((_u: string, dest: { uri: string }) => new Promise((r) => (finish = () => r(dest))));
    const t = await renderPeek();
    await fireEvent.press(t.getByTestId('peek-save'));
    await advance(0);
    expect(t.getByTestId('peek-save-busy')).toBeTruthy();
    await fireEvent.press(t.getByTestId('peek-save'));
    await advance(0);
    expect(download).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
    expect(t.queryByTestId('peek-save-busy')).toBeNull();
  });
});

describe('landscape + control mode', () => {
  /** Mocks recording every POST /api/pc/input body. */
  function recordingInput() {
    const bodies: unknown[] = [];
    const mocks = {
      ...pcMocks,
      'POST /api/pc/input': ({ body }: { body: unknown }) => {
        bodies.push(body);
        return { ok: true };
      },
    };
    return { bodies, mocks };
  }

  const responder = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y } });

  test('landscape chip and Control switch are in the chrome; keyboard button appears in control mode', async () => {
    const { mocks } = recordingInput();
    const t = await renderPeek({ mocks });
    await load(t);
    expect(t.getByTestId('peek-landscape')).toBeTruthy();
    expect(t.getByTestId('peek-control')).toBeTruthy();
    expect(t.queryByTestId('peek-keyboard-btn')).toBeNull();
    await fireEvent.press(t.getByTestId('peek-control'));
    expect(t.getByTestId('peek-keyboard-btn')).toBeTruthy();
    expect(t.getByTestId('peek-control').props.accessibilityState.checked).toBe(true);
  });

  test('control mode: tap clicks, double tap double-clicks, drag drags (fractions of the picture)', async () => {
    const { bodies, mocks } = recordingInput();
    const t = await renderPeek({ mocks });
    await load(t); // 1600x1000 frame fitted into 402x874 → fit 402 x 251.25
    await fireEvent.press(t.getByTestId('peek-control'));
    const pic = t.getByTestId('peek-frame-picture');
    // single tap at the picture centre → click (after the double-tap window)
    await act(async () => fireEvent(pic, 'onResponderGrant', responder(201, 125)));
    await act(async () => fireEvent(pic, 'onResponderRelease', responder(201, 125)));
    await advance(300);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ type: 'click', button: 'left' });
    expect((bodies[0] as { x: number }).x).toBeCloseTo(0.5);
    expect((bodies[0] as { y: number }).y).toBeCloseTo(125 / 251.25);
    // two quick taps → one double-click
    bodies.length = 0;
    await act(async () => fireEvent(pic, 'onResponderGrant', responder(100, 60)));
    await act(async () => fireEvent(pic, 'onResponderRelease', responder(100, 60)));
    await act(async () => fireEvent(pic, 'onResponderGrant', responder(100, 60)));
    await act(async () => fireEvent(pic, 'onResponderRelease', responder(100, 60)));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ type: 'click', button: 'left', double: true });
    expect((bodies[0] as { x: number }).x).toBeCloseTo(100 / 402);
    expect((bodies[0] as { y: number }).y).toBeCloseTo(60 / 251.25);
    // press, move, release → drag
    bodies.length = 0;
    await act(async () => fireEvent(pic, 'onResponderGrant', responder(50, 50)));
    await act(async () => fireEvent(pic, 'onResponderMove', responder(200, 120)));
    await act(async () => fireEvent(pic, 'onResponderRelease', responder(200, 120)));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ type: 'drag' });
    expect((bodies[0] as { fromX: number }).fromX).toBeCloseTo(50 / 402);
    expect((bodies[0] as { fromY: number }).fromY).toBeCloseTo(50 / 251.25);
    expect((bodies[0] as { toX: number }).toX).toBeCloseTo(200 / 402);
    expect((bodies[0] as { toY: number }).toY).toBeCloseTo(120 / 251.25);
  });

  test('keyboard sheet sends typed text and quick keys to the PC', async () => {
    const { bodies, mocks } = recordingInput();
    const t = await renderPeek({ mocks });
    await load(t);
    await fireEvent.press(t.getByTestId('peek-control'));
    await fireEvent.press(t.getByTestId('peek-keyboard-btn'));
    expect(t.getByTestId('peek-keyboard-sheet')).toBeTruthy();
    await fireEvent.changeText(t.getByTestId('peek-keyboard-input'), 'hello PC');
    await fireEvent.press(t.getByTestId('peek-keyboard-send'));
    expect(bodies).toEqual([{ type: 'type', text: 'hello PC' }]);
    await fireEvent.press(t.getByTestId('peek-key-enter'));
    expect(bodies.at(-1)).toEqual({ type: 'key', key: 'VK_RETURN' });
    await fireEvent.press(t.getByTestId('peek-key-copy'));
    expect(bodies.at(-1)).toEqual({ type: 'keys', keys: ['VK_CONTROL', 'C'] });
  });
});
