/** Files · Download & preview — the file screen: previews, Open (download → Quick Look), share, progress, errors. */
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import * as Sharing from 'expo-sharing';
import { useVideoPlayer } from 'expo-video';
import { toast } from '@/core/ui';
import type { MockHandlers } from '@/shared/mock';
import { renderWithApp } from '@/shared/testing';
import { cacheKey } from './download/cache';
import { FileScreen } from './FileScreen';
import { filesMocks, mockStat } from './mocks';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismiss: jest.fn(), replace: jest.fn() },
  useNavigation: () => ({ getState: () => undefined }),
  useFocusEffect: jest.fn(),
  useIsFocused: jest.fn(() => true),
  useLocalSearchParams: jest.fn(() => ({})),
  Stack: () => null,
}));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));

/** A tiny in-memory file system behind expo-file-system's File / Directory / Paths. */
const mockFs = {
  files: new Map<string, number>(),
  canPreview: true,
  previewed: [] as { uri: string; title?: string }[],
  download: jest.fn(),
};
jest.mock('expo-file-system', () => {
  const join = (parts: unknown[]) => parts.map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri)).join('/');
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    create() {}
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return mockFs.files.has(this.uri);
    }
    get size() {
      return mockFs.files.get(this.uri) ?? 0;
    }
    delete() {
      mockFs.files.delete(this.uri);
    }
    canPreview() {
      return Promise.resolve(mockFs.canPreview);
    }
    preview(opts?: { title?: string }) {
      mockFs.previewed.push({ uri: this.uri, title: opts?.title });
      return Promise.resolve();
    }
    static downloadFileAsync(...args: unknown[]) {
      return mockFs.download(...args);
    }
  }
  return { File, Directory, Paths: { cache: new Directory('file:///cache') } };
});
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(() => Promise.resolve(true)), shareAsync: jest.fn(() => Promise.resolve()) }));
jest.mock('expo-video', () => {
  const { View } = jest.requireActual('react-native');
  return {
    useVideoPlayer: jest.fn((_source: unknown, setup?: (p: unknown) => void) => {
      const player = { status: 'loading', play: jest.fn(), pause: jest.fn() };
      setup?.(player);
      return player;
    }),
    VideoView: (props: object) => <View {...props} />,
  };
});
const mockVideoStatus = { current: 'readyToPlay' };
jest.mock('expo', () => ({ ...jest.requireActual('expo'), useEvent: jest.fn(() => ({ status: mockVideoStatus.current })) }));

const PDF = 'D:\\Projects\\invoice-2026-12.pdf';
const PDF_SIZE = 2_400_000;

type DownloadArgs = [string, { uri: string }, { headers: Record<string, string>; onProgress?: (p: { bytesWritten: number; totalBytes: number }) => void; signal?: AbortSignal }];

/** Default download: reports half, then "writes" the whole file. */
function instantDownload(size = PDF_SIZE) {
  return async (...[, target, opts]: DownloadArgs) => {
    opts.onProgress?.({ bytesWritten: size / 2, totalBytes: size });
    mockFs.files.set(target.uri, size);
    return target;
  };
}

beforeEach(() => {
  mockFs.files.clear();
  mockFs.previewed = [];
  mockFs.canPreview = true;
  mockFs.download.mockImplementation(instantDownload());
  mockVideoStatus.current = 'readyToPlay';
});
afterEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  toast.dismiss();
});

describe('file screen · documents', () => {
  test('a PDF: icon tile with its extension, cobalt Open with the download size, share in the top bar', async () => {
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await t.findByTestId('file-open');
    expect(t.getByTestId('file-tile')).toBeTruthy();
    expect(t.getByText('PDF')).toBeTruthy();
    expect(t.getByText('Downloads 2.4 MB from LAPTOP')).toBeTruthy();
    expect(t.getByLabelText('Share invoice-2026-12.pdf')).toBeTruthy();
    expect(t.getByText('PDF document')).toBeTruthy();
  });

  test('Open downloads into the cache with the auth headers, then shows Quick Look; the second Open needs no download', async () => {
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('file-open'));
    await waitFor(() => expect(mockFs.previewed).toHaveLength(1));
    const [url, target, opts] = mockFs.download.mock.calls[0] as DownloadArgs;
    expect(url).toContain('/api/files/download');
    expect(decodeURIComponent(url)).toContain(PDF);
    expect(opts.headers).toEqual({});
    expect(target.uri).toMatch(/^file:\/\/\/cache\/pc-files\/[a-z0-9]+\/invoice-2026-12\.pdf$/);
    expect(mockFs.previewed[0]).toEqual({ uri: target.uri, title: 'invoice-2026-12.pdf' });
    await t.findByText('On this iPhone');

    await fireEvent.press(t.getByTestId('file-open'));
    await waitFor(() => expect(mockFs.previewed).toHaveLength(2));
    expect(mockFs.download).toHaveBeenCalledTimes(1);
  });

  test('a copy downloaded earlier opens at once; a copy of an older version (other size) is downloaded again', async () => {
    const stat = mockStat(PDF);
    mockFs.files.set(`file:///cache/pc-files/${cacheKey(stat)}/invoice-2026-12.pdf`, PDF_SIZE);
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await t.findByText('On this iPhone');
    await fireEvent.press(t.getByTestId('file-open'));
    await waitFor(() => expect(mockFs.previewed).toHaveLength(1));
    expect(mockFs.download).not.toHaveBeenCalled();

    mockFs.files.clear();
    mockFs.files.set(`file:///cache/pc-files/${cacheKey(stat)}/invoice-2026-12.pdf`, 1_000); // cut short
    const u = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await u.findByText('Downloads 2.4 MB from LAPTOP');
  });

  test('download progress card with percent and bytes; Cancel stops it quietly and keeps nothing', async () => {
    const error = jest.spyOn(toast, 'error');
    let report: (bytes: number) => void = () => {};
    mockFs.download.mockImplementation((...[, target, opts]: DownloadArgs) => {
      mockFs.files.set(target.uri, 10); // partial file on disk
      return new Promise((_, reject) => {
        report = (bytes) => opts.onProgress?.({ bytesWritten: bytes, totalBytes: PDF_SIZE });
        opts.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    });
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('file-open'));
    await t.findByTestId('download-progress');
    expect(t.getByText('Downloading…')).toBeTruthy();
    expect(t.getByText('0%')).toBeTruthy();
    await act(async () => report(1_200_000));
    expect(t.getByText('50%')).toBeTruthy();
    expect(t.getByText('1.2 MB of 2.4 MB')).toBeTruthy();
    expect(t.getByTestId('download-progress').props.accessibilityValue).toEqual({ min: 0, max: 100, now: 50 });
    expect(t.getByTestId('file-share').props.accessibilityState).toMatchObject({ disabled: true });

    await fireEvent.press(t.getByTestId('download-cancel'));
    await t.findByTestId('file-open');
    expect(t.queryByTestId('download-progress')).toBeNull();
    expect(error).not.toHaveBeenCalled();
    expect(mockFs.previewed).toHaveLength(0);
    expect(mockFs.files.size).toBe(0);
    expect(t.getByText('Downloads 2.4 MB from LAPTOP')).toBeTruthy();
  });

  test('download errors say why: 404 moved, 403 no access, no status = PC unreachable', async () => {
    const error = jest.spyOn(toast, 'error');
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await t.findByTestId('file-open');
    const cases: [string, string][] = [
      // The exact expo-file-system 58 iOS messages (FileSystemDownloadTask.swift / FileSystemDownload.swift).
      ['Unable to download a file: server returned HTTP 404', 'It may have been moved or deleted on the PC.'],
      ['Unable to download a file: response has status 403', 'Windows doesn’t allow reading this file.'],
      ['The Internet connection appears to be offline.', 'Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.'],
    ];
    for (const [message, said] of cases) {
      mockFs.download.mockRejectedValueOnce(new Error(message));
      await fireEvent.press(t.getByTestId('file-open'));
      await waitFor(() => expect(error).toHaveBeenLastCalledWith('Couldn’t download invoice-2026-12.pdf', said));
      await t.findByTestId('file-open');
    }
    expect(mockFs.previewed).toHaveLength(0);
  });

  test('files Quick Look can’t show go to the share sheet instead', async () => {
    mockFs.canPreview = false;
    const t = await renderWithApp(<FileScreen path={'D:\\Projects\\scripts\\setup.ps1'} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('file-open'));
    await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));
    expect((Sharing.shareAsync as jest.Mock).mock.calls[0][0]).toMatch(/setup\.ps1$/);
    expect((Sharing.shareAsync as jest.Mock).mock.calls[0][1]).toEqual({ dialogTitle: 'setup.ps1' });
    expect(mockFs.previewed).toHaveLength(0);
  });

  test('share button: downloads ("Preparing to share…") then opens the share sheet; no sharing → error toast', async () => {
    const error = jest.spyOn(toast, 'error');
    let finish: () => void = () => {};
    mockFs.download.mockImplementationOnce(
      (...[, target]: DownloadArgs) =>
        new Promise((resolve) => {
          finish = () => {
            mockFs.files.set(target.uri, PDF_SIZE);
            resolve(target);
          };
        }),
    );
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('file-share'));
    await t.findByText('Preparing to share…');
    await act(async () => finish());
    await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));
    expect(mockFs.previewed).toHaveLength(0);

    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    await fireEvent.press(t.getByTestId('file-share'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Sharing isn’t available', 'This device can’t share files.'));
    expect(Sharing.shareAsync).toHaveBeenCalledTimes(1);
  });

  test('Quick Look failing → "Couldn’t open" toast', async () => {
    const error = jest.spyOn(toast, 'error');
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await t.findByTestId('file-open');
    const File = (jest.requireMock('expo-file-system') as { File: { prototype: { preview: () => Promise<void> } } }).File;
    jest.spyOn(File.prototype, 'preview').mockRejectedValueOnce(new Error('QL'));
    await fireEvent.press(t.getByTestId('file-open'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Couldn’t open invoice-2026-12.pdf'));
  });

  test('a double tap starts one download only', async () => {
    let finish: () => void = () => {};
    mockFs.download.mockImplementationOnce(
      (...[, target]: DownloadArgs) =>
        new Promise((resolve) => {
          finish = () => {
            mockFs.files.set(target.uri, PDF_SIZE);
            resolve(target);
          };
        }),
    );
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('file-open'));
    await fireEvent.press(t.getByTestId('file-share'));
    await act(async () => finish());
    await waitFor(() => expect(mockFs.previewed).toHaveLength(1));
    expect(mockFs.download).toHaveBeenCalledTimes(1);
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
  });

  test('leaving the screen while downloading stops the download', async () => {
    let signal: AbortSignal | undefined;
    mockFs.download.mockImplementationOnce((...[, , opts]: DownloadArgs) => {
      signal = opts.signal;
      return new Promise(() => {});
    });
    const t = await renderWithApp(<FileScreen path={PDF} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('file-open'));
    await t.findByTestId('download-progress');
    await act(async () => t.unmount());
    expect(signal?.aborted).toBe(true);
  });
});

describe('file screen · pictures and videos', () => {
  test('an image shows the picture itself (same URL as its row thumbnail); tapping it opens Quick Look', async () => {
    const path = 'C:\\Users\\me\\Pictures\\IMG_2041.jpg';
    const t = await renderWithApp(<FileScreen path={path} />, { mocks: filesMocks });
    const preview = await t.findByTestId('image-preview');
    expect(t.queryByTestId('file-tile')).toBeNull();
    const img = t.getByTestId('image-preview-picture');
    expect(JSON.stringify(img.props.source)).toContain(t.client.media('/api/files/download', { path }).uri);
    await fireEvent.press(preview);
    await waitFor(() => expect(mockFs.previewed).toHaveLength(1));
    expect(mockFs.download).toHaveBeenCalledTimes(1);
  });

  test('a picture that fails to load falls back to the icon tile', async () => {
    const t = await renderWithApp(<FileScreen path={'C:\\Users\\me\\Pictures\\IMG_2041.jpg'} />, { mocks: filesMocks });
    await t.findByTestId('image-preview');
    await act(async () => t.getByTestId('image-preview-picture').props.onError({ nativeEvent: { error: 'decode' } }));
    expect(t.getByTestId('file-tile')).toBeTruthy();
  });

  test('a video: dark card + play button; nothing streams until play, then expo-video gets the URL and auth headers', async () => {
    const t = await renderWithApp(<FileScreen path={'D:\\Projects\\demo-recording.mp4'} />, { mocks: filesMocks });
    await t.findByTestId('video-preview');
    expect(t.getByText('148 MB · streams from LAPTOP')).toBeTruthy();
    expect(useVideoPlayer).not.toHaveBeenCalled();
    await fireEvent.press(t.getByLabelText('Play demo-recording.mp4'));
    expect(t.getByTestId('video-player')).toBeTruthy();
    const source = t.client.media('/api/files/download', { path: 'D:\\Projects\\demo-recording.mp4' });
    // Same download URL plus the file's version (size-modified) as the cache key.
    expect(useVideoPlayer).toHaveBeenCalledWith({ uri: expect.stringMatching(new RegExp(`^${source.uri.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}&v=\\d+-\\d+$`)), headers: source.headers }, expect.any(Function));
    const player = (useVideoPlayer as jest.Mock).mock.results[0].value as { play: jest.Mock };
    expect(player.play).toHaveBeenCalled();
    expect(t.getByTestId('video-player').props.nativeControls).toBe(true);
  });

  test('leaving the screen (another tab, a pushed screen) pauses the video — no sound from nowhere', async () => {
    const router = jest.requireMock('expo-router') as { useFocusEffect: jest.Mock };
    const blurs: (() => void)[] = [];
    router.useFocusEffect.mockImplementation((effect: () => (() => void) | void) => {
      const cleanup = effect();
      if (cleanup) blurs.push(cleanup);
    });
    const t = await renderWithApp(<FileScreen path={'D:\\Projects\\demo-recording.mp4'} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('video-play'));
    const player = (useVideoPlayer as jest.Mock).mock.results[0].value as { play: jest.Mock; pause: jest.Mock };
    expect(player.play).toHaveBeenCalled();
    expect(player.pause).not.toHaveBeenCalled();
    await act(async () => blurs.forEach((blur) => blur()));
    expect(player.pause).toHaveBeenCalled();
    router.useFocusEffect.mockReset();
  });

  test('a video the player can’t play says so (open it instead)', async () => {
    mockVideoStatus.current = 'error';
    const t = await renderWithApp(<FileScreen path={'D:\\Projects\\demo-recording.mp4'} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('video-play'));
    expect(t.getByTestId('video-error')).toBeTruthy();
    expect(t.getByTestId('file-open')).toBeTruthy();
  });

  test('formats iPhone can’t play (mkv) and huge pictures get the icon tile, not a preview', async () => {
    const at = new Date().toISOString();
    const mocks: MockHandlers = {
      'GET /api/files/stat': (req) => {
        const name = req.query.path.split('\\').pop()!;
        const ext = name.split('.').pop()!;
        const size = ext === 'png' ? 90_000_000 : 3_000_000_000;
        return { name, path: req.query.path, type: 'file', size, modifiedAt: at, createdAt: at, ext, hidden: false, parent: 'D:\\Media' };
      },
    };
    const a = await renderWithApp(<FileScreen path={'D:\\Media\\film.mkv'} />, { mocks });
    await a.findByTestId('file-tile');
    expect(a.queryByTestId('video-preview')).toBeNull();
    expect(a.getByText('Downloads 3 GB from LAPTOP')).toBeTruthy();
    const b = await renderWithApp(<FileScreen path={'D:\\Media\\poster.png'} />, { mocks });
    await b.findByTestId('file-tile');
    expect(b.queryByTestId('image-preview')).toBeNull();
  });

  test('a folder path shows its details and "Open folder" instead of download / share', async () => {
    const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
    const t = await renderWithApp(<FileScreen path={'D:\\Projects\\scripts'} />, { mocks: filesMocks });
    await fireEvent.press(await t.findByTestId('file-open-folder'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/files', params: { path: 'D:\\Projects\\scripts' } });
    expect(t.queryByTestId('file-open')).toBeNull();
    expect(t.queryByTestId('file-share')).toBeNull();
  });
});
