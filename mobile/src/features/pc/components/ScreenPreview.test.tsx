import { act, fireEvent } from '@testing-library/react-native';
import { useState } from 'react';
import { Pressable } from 'react-native';
import { renderWithApp } from '@/shared/testing';
import { ScreenPreview } from './ScreenPreview';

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
/** Every source URI the preview rendered — each distinct one is a screenshot request on the PC. */
const mockUris: string[] = [];

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-18T10:00:00Z') });
  mockUris.length = 0;
});
afterEach(() => jest.useRealTimers());

const img = (t: Awaited<ReturnType<typeof renderWithApp>>) => t.getByTestId('screen-preview-image');

async function load(t: Awaited<ReturnType<typeof renderWithApp>>, width = 1920, height = 1080) {
  await act(async () => img(t).props.onLoad({ source: { width, height, url: 'x', mediaType: 'image/jpeg', isAnimated: false }, cacheType: 'none' }));
}

test('requests /api/pc/screen at 800 px wide with auth-ready media source', async () => {
  const t = await renderWithApp(<ScreenPreview active />);
  expect(img(t).props.source.uri).toMatch(/^mock:\/\/\/api\/pc\/screen\?maxWidth=800&t=\d+$/);
  expect(img(t).props.source.headers).toEqual({});
  expect(t.getByTestId('screen-preview-loading')).toBeTruthy();
  expect(t.queryByTestId('screen-preview-chip')).toBeNull();
});

test('after a frame loads: "Live · just now", then the age ticks', async () => {
  const t = await renderWithApp(<ScreenPreview active />);
  await load(t);
  expect(t.queryByTestId('screen-preview-loading')).toBeNull();
  expect(t.getByTestId('screen-preview-chip')).toHaveTextContent('Live · just now');
  await act(async () => jest.advanceTimersByTime(5_000));
  expect(t.getByTestId('screen-preview-chip')).toHaveTextContent('Live · 5s ago');
  expect(t.getByTestId('screen-preview').props.accessibilityLabel).toBe('PC screen, updated 5s ago');
});

test('fetches a new frame every 10 s while active (cache-busting t param)', async () => {
  const t = await renderWithApp(<ScreenPreview active />);
  const first = img(t).props.source.uri;
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(img(t).props.source.uri).not.toBe(first);
});

test('mounting requests exactly one frame (the clock reuses the initial stamp)', async () => {
  // Let the clock move between the first render and the effect, as it does on a device.
  let clock = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => (clock += 7));
  try {
    await renderWithApp(<ScreenPreview active />);
    expect(new Set(mockUris).size).toBe(1);
  } finally {
    jest.restoreAllMocks();
  }
});

test('coming back into focus fetches a new frame only if the last one is older than 1 s', async () => {
  function Harness() {
    const [active, setActive] = useState(true);
    return (
      <>
        <ScreenPreview active={active} />
        <Pressable testID="toggle" onPress={() => setActive((a) => !a)} />
      </>
    );
  }
  const t = await renderWithApp(<Harness />);
  const first = img(t).props.source.uri;
  await fireEvent.press(t.getByTestId('toggle'));
  await act(async () => jest.advanceTimersByTime(300));
  await fireEvent.press(t.getByTestId('toggle'));
  expect(img(t).props.source.uri).toBe(first);
  await fireEvent.press(t.getByTestId('toggle'));
  await act(async () => jest.advanceTimersByTime(5_000));
  await fireEvent.press(t.getByTestId('toggle'));
  expect(img(t).props.source.uri).not.toBe(first);
});

test('does not refresh while inactive (tab not focused / app in background)', async () => {
  const t = await renderWithApp(<ScreenPreview active={false} />);
  const first = img(t).props.source.uri;
  await act(async () => jest.advanceTimersByTime(30_000));
  expect(img(t).props.source.uri).toBe(first);
});

test('refreshKey bump (pull-to-refresh) fetches a frame now', async () => {
  function Harness() {
    const [key, setKey] = useState(0);
    return (
      <>
        <ScreenPreview active={false} refreshKey={key} />
        <Pressable testID="bump" onPress={() => setKey((k) => k + 1)} />
      </>
    );
  }
  const t = await renderWithApp(<Harness />);
  const first = img(t).props.source.uri;
  jest.advanceTimersByTime(50);
  await fireEvent.press(t.getByTestId('bump'));
  expect(img(t).props.source.uri).not.toBe(first);
});

test('first frame fails → "Screen unavailable", tap retries', async () => {
  const onPress = jest.fn();
  const t = await renderWithApp(<ScreenPreview active onPress={onPress} />);
  await act(async () => img(t).props.onError({ error: '409' }));
  expect(t.getByTestId('screen-preview-error')).toBeTruthy();
  expect(t.getByText('Screen unavailable')).toBeTruthy();
  const first = img(t).props.source.uri;
  jest.advanceTimersByTime(50);
  await fireEvent.press(t.getByTestId('screen-preview'));
  expect(onPress).not.toHaveBeenCalled();
  expect(img(t).props.source.uri).not.toBe(first);
  expect(t.queryByTestId('screen-preview-error')).toBeNull();
});

test('a later frame fails → keeps the last frame, chip says "Paused"', async () => {
  const t = await renderWithApp(<ScreenPreview active />);
  await load(t);
  await act(async () => jest.advanceTimersByTime(3_000));
  await act(async () => img(t).props.onError({ error: 'network' }));
  expect(t.getByTestId('screen-preview-chip')).toHaveTextContent('Paused · 3s ago');
  expect(t.queryByTestId('screen-preview-error')).toBeNull();
});

test('tap opens the full screen peek', async () => {
  const onPress = jest.fn();
  const t = await renderWithApp(<ScreenPreview active onPress={onPress} />);
  await load(t);
  await fireEvent.press(t.getByTestId('screen-preview'));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('ultra-wide (multi-monitor) frames are letterboxed instead of cropped', async () => {
  const t = await renderWithApp(<ScreenPreview active />);
  expect(img(t).props.contentFit).toBe('cover');
  await load(t, 4480, 1440);
  expect(img(t).props.contentFit).toBe('contain');
});
