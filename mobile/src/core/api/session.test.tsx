import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import { ApiError, useApi } from '@/shared/api';
import { coreMocks } from '../mocks';
import { ApiProvider, createMockAppClient, createPairingClient } from './ApiProvider';
import { mockMedia, MOCK_PHOTOS } from './mock-media';
import { createQueryClient, shouldRetry } from './query';
import { MOCK_PC, PcSessionProvider, usePcSession } from './session';
import type { PcRecord, PcStoreLike } from './store';
import { emitUnpaired } from './unpaired';

const pc: PcRecord = { baseUrl: 'http://laptop:7420', token: 'tok', deviceId: 'd1', pcName: 'LAPTOP' };

function memoryStore(initial: PcRecord | null = null) {
  let saved = initial;
  return {
    load: jest.fn(async () => saved),
    save: jest.fn(async (p: PcRecord) => void (saved = p)),
    clear: jest.fn(async () => void (saved = null)),
  } satisfies PcStoreLike;
}

function Probe() {
  const s = usePcSession();
  const api = useApi();
  return (
    <>
      <Text testID="status">{`${s.status}:${s.pc?.pcName ?? '-'}`}</Text>
      <Text testID="media">{api.media('/api/pc/screen').uri}</Text>
      <Pressable onPress={() => s.signIn(pc)}>
        <Text>sign in</Text>
      </Pressable>
      <Pressable onPress={() => s.signOut()}>
        <Text>sign out</Text>
      </Pressable>
    </>
  );
}

async function renderSession(store: PcStoreLike, mock = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const t = await render(
    <QueryClientProvider client={qc}>
      <PcSessionProvider store={store} mock={mock}>
        <ApiProvider>
          <Probe />
        </ApiProvider>
      </PcSessionProvider>
    </QueryClientProvider>,
  );
  return { ...t, qc };
}

describe('PcSessionProvider + ApiProvider', () => {
  test('loading → paired from the store; the API client points at the PC with the token', async () => {
    const t = await renderSession(memoryStore(pc));
    expect(await t.findByText('paired:LAPTOP')).toBeTruthy();
    expect(t.getByTestId('media').props.children).toBe('http://laptop:7420/api/pc/screen');
  });

  test('nothing saved → unpaired; the client refuses calls', async () => {
    const t = await renderSession(memoryStore(null));
    expect(await t.findByText('unpaired:-')).toBeTruthy();
    expect(t.getByTestId('media').props.children).toBe('');
  });

  test('signIn saves and enters; signOut clears store and cached queries', async () => {
    const store = memoryStore(null);
    const t = await renderSession(store);
    await t.findByText('unpaired:-');
    await act(() => fireEvent.press(t.getByText('sign in')));
    expect(store.save).toHaveBeenCalledWith(pc);
    await t.findByText('paired:LAPTOP');
    t.qc.setQueryData(['x'], 1);
    await act(() => fireEvent.press(t.getByText('sign out')));
    await t.findByText('unpaired:-');
    expect(store.clear).toHaveBeenCalled();
    expect(t.qc.getQueryData(['x'])).toBeUndefined();
  });

  test('a 401 anywhere (emitUnpaired) signs the phone out', async () => {
    const store = memoryStore(pc);
    const t = await renderSession(store);
    await t.findByText('paired:LAPTOP');
    await act(async () => emitUnpaired());
    await t.findByText('unpaired:-');
    expect(store.clear).toHaveBeenCalled();
  });

  test('a 401 for the current token signs out; a late 401 for an OLD token (re-paired since) is ignored', async () => {
    const store = memoryStore({ ...pc, token: 'new-token' });
    const t = await renderSession(store);
    await t.findByText('paired:LAPTOP');
    await act(async () => emitUnpaired('old-token'));
    expect(t.getByTestId('status').props.children).toBe('paired:LAPTOP');
    expect(store.clear).not.toHaveBeenCalled();
    await act(async () => emitUnpaired('new-token'));
    await t.findByText('unpaired:-');
    expect(store.clear).toHaveBeenCalled();
  });

  test('createQueryClient: no focus refetch (the socket reconnect refetches once after a resume)', () => {
    expect(createQueryClient().getDefaultOptions().queries?.refetchOnWindowFocus).toBe(false);
  });

  test('mock mode: paired with the sample LAPTOP immediately, no store access', async () => {
    const store = memoryStore(null);
    const t = await renderSession(store, true);
    expect(t.getByTestId('status').props.children).toBe(`paired:${MOCK_PC.pcName}`);
    expect(store.load).not.toHaveBeenCalled();
  });

  test('usePcSession outside the provider throws a clear error', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    function Bad() {
      usePcSession();
      return null;
    }
    await expect(render(<Bad />)).rejects.toThrow('usePcSession() used outside <PcSessionProvider>');
    (console.error as jest.Mock).mockRestore();
  });
});

describe('mock clients', () => {
  test('createMockAppClient answers from the given handlers with bundled sample media', async () => {
    const c = createMockAppClient(coreMocks, 0);
    await expect(c.get('/api/core/info')).resolves.toMatchObject({ hostname: 'LAPTOP', version: '0.1.0' });
    expect(c.media('/api/pc/screen')).toEqual({ uri: '/mock/screen.jpg', headers: {} });
  });

  test('createPairingClient talks to the typed address without a token', async () => {
    const fetchSpy = jest.fn().mockResolvedValue({ ok: true, status: 200, statusText: '', text: async () => '{"hostname":"LAPTOP"}' });
    const original = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const c = createPairingClient('http://laptop:7420');
      await expect(c.get('/api/health')).resolves.toEqual({ hostname: 'LAPTOP' });
      expect(fetchSpy.mock.calls[0][0]).toBe('http://laptop:7420/api/health');
      expect(fetchSpy.mock.calls[0][1].headers.Authorization).toBeUndefined();
    } finally {
      globalThis.fetch = original;
    }
  });

  test('createPairingClient in mock mode uses the mocks', async () => {
    process.env.EXPO_PUBLIC_MOCK = '1';
    try {
      const c = createPairingClient('http://anything:7420');
      await expect(c.get('/api/health')).resolves.toMatchObject({ app: 'pc-remote', hostname: 'LAPTOP' });
    } finally {
      delete process.env.EXPO_PUBLIC_MOCK;
    }
  });
});

describe('mockMedia', () => {
  test('screen and video posters map to their samples', () => {
    expect(mockMedia('/api/pc/screen', { maxWidth: 800, t: 5 }).uri).toBe('/mock/screen.jpg');
    expect(mockMedia('/api/media/items/v1/play').uri).toBe('/mock/video-poster.jpg');
    expect(mockMedia('/api/media/items/v1/hls/1/index.m3u8').uri).toBe('/mock/video-poster.jpg');
  });

  test('thumbnail and original of one item show the same photo; photos are from the bundle', () => {
    const thumb = mockMedia('/api/media/items/abc/thumb', { size: 256 }).uri;
    expect(mockMedia('/api/media/items/abc/original').uri).toBe(thumb);
    expect(MOCK_PHOTOS.map((p) => `/mock/photos/${p}.jpg`)).toContain(thumb);
    const a = mockMedia('/api/files/download', { path: 'D:\\a.jpg' }).uri;
    expect(mockMedia('/api/files/download', { path: 'D:\\a.jpg' }).uri).toBe(a);
  });

  test('different items spread over several photos', () => {
    const uris = new Set(Array.from({ length: 30 }, (_, i) => mockMedia(`/api/media/items/m${i}/thumb`).uri));
    expect(uris.size).toBeGreaterThan(5);
  });
});

test('shouldRetry: network and 5xx retry twice, 4xx/unpaired/aborted never', () => {
  expect(shouldRetry(0, new ApiError(0, 'network', ''))).toBe(true);
  expect(shouldRetry(1, new ApiError(503, 'x', ''))).toBe(true);
  expect(shouldRetry(2, new ApiError(503, 'x', ''))).toBe(false);
  expect(shouldRetry(0, new ApiError(404, 'not_found', ''))).toBe(false);
  expect(shouldRetry(0, new ApiError(401, 'unauthorized', ''))).toBe(false);
  expect(shouldRetry(0, new ApiError(0, 'unpaired', ''))).toBe(false);
  expect(shouldRetry(0, new ApiError(0, 'aborted', ''))).toBe(false);
  expect(shouldRetry(0, new Error('boom'))).toBe(true);
});
