import { act, fireEvent } from '@testing-library/react-native';
import { useContext, useLayoutEffect, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { ApiContext } from '@/shared/api';
import { clearRenderedClients, renderPc } from '../test-utils';
import { usePeekFrames, type PeekFrames } from './usePeekFrames';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));

beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-18T09:41:00Z') }));
afterEach(() => {
  clearRenderedClients();
  jest.useRealTimers();
});

/** The hook's latest committed result (written by the probe after every render, read by the tests). */
const probe: { frames: PeekFrames } = { frames: null as unknown as PeekFrames };
function Probe({ active }: { active: boolean }) {
  const frames = usePeekFrames(active);
  useLayoutEffect(() => {
    probe.frames = frames;
  });
  return <Text testID="uri">{frames.source.uri}</Text>;
}
function Harness({ start = true }: { start?: boolean }) {
  const [active, setActive] = useState(start);
  return (
    <>
      <Probe active={active} />
      <Pressable testID="toggle" onPress={() => setActive((a) => !a)} />
    </>
  );
}
const loadFrame = () => act(async () => probe.frames.onLoad({ source: { width: 1920, height: 1080, url: 'x', mediaType: 'image/jpeg', isAnimated: false }, cacheType: 'none' }));
const advance = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

test('records the frame size for zooming', async () => {
  await renderPc(<Harness />);
  await loadFrame();
  expect(probe.frames.imageSize).toEqual({ w: 1920, h: 1080 });
});

test('pauses while not on screen; coming back to a stale frame asks for one right away', async () => {
  const t = await renderPc(<Harness />);
  await loadFrame();
  const first = probe.frames.source.uri;
  await fireEvent.press(t.getByTestId('toggle')); // blurred / app in background
  await advance(60_000);
  expect(probe.frames.source.uri).toBe(first);
  await fireEvent.press(t.getByTestId('toggle'));
  await advance(0);
  expect(probe.frames.source.uri).not.toBe(first);
});

test('coming back within 5 s waits for the rest of the interval', async () => {
  const t = await renderPc(<Harness />);
  await loadFrame();
  const first = probe.frames.source.uri;
  await advance(2_000);
  await fireEvent.press(t.getByTestId('toggle'));
  await fireEvent.press(t.getByTestId('toggle'));
  await advance(2_900);
  expect(probe.frames.source.uri).toBe(first);
  await advance(100);
  expect(probe.frames.source.uri).not.toBe(first);
});

test('mock mode (same URI for every request) still counts each frame as fresh', async () => {
  function SameUri({ children }: { children: React.ReactNode }) {
    const api = useContext(ApiContext)!;
    return <ApiContext.Provider value={{ ...api, media: () => ({ uri: '/mock/screen.jpg', headers: {} }) }}>{children}</ApiContext.Provider>;
  }
  await renderPc(
    <SameUri>
      <Harness />
    </SameUri>,
  );
  await loadFrame();
  const firstAt = probe.frames.loadedAt;
  await advance(5_000);
  expect(probe.frames.loadedAt).toBeGreaterThan(firstAt!);
  expect(probe.frames.failed).toBe(false);
  // …and the loop keeps going instead of stalling into the 30 s timeout.
  await advance(40_000);
  expect(probe.frames.failed).toBe(false);
});
