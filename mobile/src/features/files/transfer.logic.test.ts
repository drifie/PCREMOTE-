/** Pure pieces of Files · Download & preview and Files · Upload. */
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { ApiError, type ApiClient, type UploadOptions } from '@/shared/api';
import { cacheKey, downloadErrorMessage, downloadStatus, isAbortError, localName } from './download/cache';
import { canPlayVideo, canPreviewImage } from './kinds';
import { moreMenuSections } from './menus';
import { mockList, mockUpload, numberedName, resetMockUploads } from './mocks';
import { DEFAULT_PREFS } from './prefs';
import { countOf, nounFor, percent, uploadedTitle, uploadingTitle } from './upload/labels';
import { fallbackName, pickFiles, pickPhotos } from './upload/pick';
import { uploadErrorMessage, uploadReport } from './upload/report';
import { runUpload, weightsOf, type PickedFile } from './upload/run';
import { cancelUpload, getUpload, resetUploads, startUpload } from './upload/store';

jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));

const file = (name: string, size: number | null, media: PickedFile['media'] = 'image'): PickedFile => ({ uri: `file:///${name}`, name, type: 'image/jpeg', size, media });

/** A fake client whose upload reports half, then answers per file via `answer`. */
function fakeApi(answer: (name: string, i: number) => unknown, opts: { signalAware?: boolean } = {}) {
  const calls: { name: string; query: unknown }[] = [];
  const api = {
    upload: jest.fn(async (_path: string, files: { name: string }[], o: UploadOptions) => {
      calls.push({ name: files[0].name, query: o.query });
      o.onProgress?.(0.5);
      if (opts.signalAware && o.signal?.aborted) throw new ApiError(0, 'aborted', 'Upload cancelled.');
      const r = answer(files[0].name, calls.length - 1);
      if (r instanceof Error) throw r;
      return r ?? { dir: 'D:\\X', items: [{ name: files[0].name }] };
    }),
  } as unknown as ApiClient;
  return { api, calls };
}

afterEach(() => {
  resetUploads();
  resetMockUploads();
});

describe('labels', () => {
  test('counts, nouns, titles, percent', () => {
    expect(countOf(1, 'photo')).toBe('1 photo');
    expect(countOf(1200, 'file')).toBe('1,200 files');
    expect(nounFor(['image', 'image'])).toBe('photo');
    expect(nounFor(['video'])).toBe('video');
    expect(nounFor(['image', 'video'])).toBe('item');
    expect(nounFor(['file'])).toBe('file');
    expect(nounFor([])).toBe('item');
    expect(uploadingTitle(3, 'photo')).toBe('Uploading 3 photos');
    expect(uploadedTitle(1, 'file')).toBe('Uploaded 1 file');
    expect(percent(0.62)).toBe('62%');
    expect(percent(0.999)).toBe('99%');
    expect(percent(1)).toBe('99%');
    expect(percent(1, true)).toBe('100%');
    expect(percent(-1)).toBe('0%');
  });
});

describe('runUpload', () => {
  test('weights: sizes, unknown sizes count as the average', () => {
    expect(weightsOf([file('a', 100), file('b', null), file('c', 300)])).toEqual([100, 200, 300]);
    expect(weightsOf([file('a', null), file('b', 0)])).toEqual([1, 1]);
  });

  test('one request per file with dir + conflict=rename; progress over all bytes; finished count', async () => {
    const { api, calls } = fakeApi(() => undefined);
    const progress: [number, number][] = [];
    const saved: string[] = [];
    const out = await runUpload(api, [file('a.jpg', 100), file('b.jpg', 300)], 'D:\\X', {
      onProgress: (f, n) => progress.push([f, n]),
      onSaved: (s) => saved.push(s.name),
    });
    expect(calls).toEqual([
      { name: 'a.jpg', query: { dir: 'D:\\X', conflict: 'rename' } },
      { name: 'b.jpg', query: { dir: 'D:\\X', conflict: 'rename' } },
    ]);
    expect(progress).toEqual([
      [50 / 400, 0],
      [100 / 400, 1],
      [250 / 400, 1],
      [1, 2],
    ]);
    expect(saved).toEqual(['a.jpg', 'b.jpg']);
    expect(out).toMatchObject({ failures: [], stoppedBy: null, cancelled: false });
  });

  test('a file the PC refuses is skipped; a folder / network problem stops the rest', async () => {
    const tooBig = new ApiError(413, 'file_too_large', 'too large');
    const a = fakeApi((name) => (name === 'b' ? tooBig : undefined));
    const out = await runUpload(a.api, [file('a', 1), file('b', 1), file('c', 1)], 'D:\\X');
    expect(out.saved.map((s) => s.name)).toEqual(['a', 'c']);
    expect(out.failures).toEqual([{ name: 'b', error: tooBig }]);

    const down = new ApiError(0, 'network', 'down');
    const b = fakeApi((name) => (name === 'b' ? down : undefined));
    const out2 = await runUpload(b.api, [file('a', 1), file('b', 1), file('c', 1)], 'D:\\X');
    expect(b.calls).toHaveLength(2);
    expect(out2.stoppedBy).toBe(down);
  });

  test('cancel: an aborted request or signal ends it as cancelled (not an error)', async () => {
    const abort = new AbortController();
    const { api, calls } = fakeApi(
      (_, i) => {
        if (i === 0) abort.abort();
        return undefined;
      },
      { signalAware: true },
    );
    const out = await runUpload(api, [file('a', 1), file('b', 1)], 'D:\\X', { signal: abort.signal });
    expect(calls).toHaveLength(1);
    expect(out).toMatchObject({ cancelled: true, stoppedBy: null });
    const c = fakeApi(() => new ApiError(0, 'aborted', 'Upload cancelled.'));
    expect((await runUpload(c.api, [file('a', 1)], 'D:\\X')).cancelled).toBe(true);
  });
});

describe('upload store', () => {
  test('one upload at a time; progress in the state; done lingers, then clears', async () => {
    jest.useFakeTimers();
    try {
      let release: () => void = () => {};
      const { api } = fakeApi(() => undefined);
      (api.upload as jest.Mock).mockImplementationOnce(async (_p: string, files: { name: string }[], o: UploadOptions) => {
        o.onProgress?.(0.5);
        await new Promise<void>((r) => (release = r));
        return { dir: 'D:\\X', items: [{ name: files[0].name }] };
      });
      const run = startUpload(api, [file('a', 100), file('b', 100)], 'D:\\X');
      await Promise.resolve();
      expect(getUpload()).toMatchObject({ count: 2, noun: 'photo', fraction: 0.25, finished: 0, phase: 'uploading', dir: 'D:\\X' });
      expect(await startUpload(api, [file('c', 1)], 'D:\\Y')).toBeNull();
      release();
      const out = await run;
      expect(out?.saved).toHaveLength(2);
      expect(getUpload()).toMatchObject({ phase: 'done', fraction: 1, finished: 2 });
      jest.advanceTimersByTime(2200);
      expect(getUpload()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('nothing picked → nothing starts; failure clears the capsule at once', async () => {
    const { api } = fakeApi(() => new ApiError(0, 'network', 'down'));
    expect(await startUpload(api, [], 'D:\\X')).toBeNull();
    const out = await startUpload(api, [file('a', 1)], 'D:\\X', 'file');
    expect(out?.stoppedBy).toBeInstanceOf(ApiError);
    expect(getUpload()).toBeNull();
  });

  test('cancelUpload aborts the request in flight', async () => {
    let signal: AbortSignal | undefined;
    const api = {
      upload: jest.fn(
        (_p: string, _f: unknown, o: UploadOptions) =>
          new Promise((_, reject) => {
            signal = o.signal;
            o.signal?.addEventListener('abort', () => reject(new ApiError(0, 'aborted', 'Upload cancelled.')));
          }),
      ),
    } as unknown as ApiClient;
    const run = startUpload(api, [file('a', 1)], 'D:\\X');
    await Promise.resolve();
    cancelUpload();
    expect(signal?.aborted).toBe(true);
    expect((await run)?.cancelled).toBe(true);
    expect(getUpload()).toBeNull();
  });
});

describe('upload report', () => {
  const base = { saved: [], failures: [], stoppedBy: null, cancelled: false };
  const saved = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}` })) as never[];

  test('all arrived → no toast (the capsule shows ✓)', () => {
    expect(uploadReport({ ...base, saved: saved(3) }, 3, 'photo', 'Projects')).toBeNull();
  });

  test('stopped / partial / failed wording', () => {
    expect(uploadReport({ ...base, cancelled: true }, 3, 'photo', 'Projects')).toEqual({ tone: 'info', title: 'Upload stopped', message: 'Nothing was saved on the PC.' });
    expect(uploadReport({ ...base, saved: saved(1), cancelled: true }, 3, 'photo', 'Projects')?.message).toBe('1 of 3 photos saved to Projects.');
    const full = new ApiError(507, 'insufficient_storage', 'Not enough free space');
    expect(uploadReport({ ...base, saved: saved(2), stoppedBy: full }, 5, 'file', 'Projects', 'LAPTOP')).toEqual({
      tone: 'error',
      title: 'Uploaded 2 of 5 files',
      message: 'There isn’t enough free space on LAPTOP.',
    });
    const taken = new ApiError(409, 'is_a_directory', 'A folder has that name');
    expect(uploadReport({ ...base, failures: [{ name: 'a', error: taken }, { name: 'b', error: taken }] }, 2, 'file', 'X')).toEqual({
      tone: 'error',
      title: 'Couldn’t upload 2 files',
      message: 'a: A folder already has that name. (+1 more)',
    });
    expect(uploadReport(base, 1, 'file', 'X')).toEqual({ tone: 'error', title: 'Couldn’t upload 1 file' });
  });

  test('error messages for the PC’s upload codes; others fall back to the shared wording', () => {
    expect(uploadErrorMessage(new ApiError(408, 'upload_stalled', 'x'))).toMatch(/keep the app open/);
    expect(uploadErrorMessage(new ApiError(403, 'access_denied', 'x'))).toBe('Windows doesn’t allow saving into this folder.');
    expect(uploadErrorMessage(new ApiError(404, 'not_found', 'x'))).toBe('The folder was moved or deleted on the PC.');
    expect(uploadErrorMessage(new ApiError(0, 'file', 'x'))).toBe('The file couldn’t be read on this iPhone.');
    expect(uploadErrorMessage(new ApiError(503, 'drive_not_responding', 'Drive D: is not responding'))).toBe('Drive D: is not responding');
  });
});

describe('pickers', () => {
  test('library: names, types and sizes from the assets; nameless items get IMG_/VID_ names', async () => {
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [
        { uri: 'u1', fileName: 'IMG_1.HEIC', mimeType: 'image/heic', fileSize: 10, type: 'image' },
        { uri: 'u2', fileName: null, type: 'video', duration: 5 },
        { uri: 'u3', fileName: '  ', mimeType: 'image/png', type: 'image' },
      ],
    });
    const picked = await pickPhotos();
    expect(picked?.[0]).toEqual({ uri: 'u1', name: 'IMG_1.HEIC', type: 'image/heic', size: 10, media: 'image' });
    expect(picked?.[1]).toMatchObject({ name: expect.stringMatching(/^VID_\d{8}_\d{6}_2\.mov$/), type: 'video/quicktime', size: null, media: 'video' });
    expect(picked?.[2]).toMatchObject({ name: expect.stringMatching(/^IMG_\d{8}_\d{6}_3\.png$/), type: 'image/png' });
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValueOnce({ canceled: true, assets: null });
    expect(await pickPhotos()).toBeNull();
  });

  test('fallback names', () => {
    const at = new Date(2026, 11, 18, 14, 5, 3);
    expect(fallbackName('image/jpeg', 'image', 0, at)).toBe('IMG_20261218_140503.jpg');
    expect(fallbackName(undefined, 'video', 1, at)).toBe('VID_20261218_140503_2.mov');
  });

  test('documents: any file; unknown types are octet-stream', async () => {
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [
        { uri: 'd1', name: 'a.pdf', mimeType: 'application/pdf', size: 5 },
        { uri: 'd2', name: 'photo.JPG' },
        { uri: 'd3', name: 'blob' },
      ],
    });
    const picked = await pickFiles();
    expect(picked).toEqual([
      { uri: 'd1', name: 'a.pdf', type: 'application/pdf', size: 5, media: 'file' },
      { uri: 'd2', name: 'photo.JPG', type: 'image/jpeg', size: null, media: 'file' },
      { uri: 'd3', name: 'blob', type: 'application/octet-stream', size: null, media: 'file' },
    ]);
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({ canceled: true, assets: null });
    expect(await pickFiles()).toBeNull();
  });
});

describe('mock upload', () => {
  test('saves into the folder for the session; taken names are numbered like the server', () => {
    const body = { files: [{ uri: 'u', name: 'notes.txt', type: 'text/plain' }, { uri: 'v', name: 'IMG_9.jpg', type: 'image/jpeg' }] };
    const res = mockUpload({ dir: 'D:/Projects/', conflict: 'rename' }, body);
    expect(res.dir).toBe('D:\\Projects');
    expect(res.items.map((i) => [i.name, i.renamed, i.originalName])).toEqual([
      ['notes (1).txt', true, 'notes.txt'],
      ['IMG_9.jpg', false, 'IMG_9.jpg'],
    ]);
    expect(res.items[1]).toMatchObject({ path: 'D:\\Projects\\IMG_9.jpg', type: 'file', ext: 'jpg', hidden: false, overwritten: false });
    const names = mockList({ path: 'D:\\Projects', limit: '1000' }).items.map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(['notes (1).txt', 'IMG_9.jpg']));
    expect(mockUpload({ dir: 'D:\\Projects' }, { files: [{ uri: 'w', name: 'IMG_9.jpg', type: 'image/jpeg' }] }).items[0].name).toBe('IMG_9 (1).jpg');
  });

  test('errors like the server: no dir, no file, protected, missing folder, no access', () => {
    const one = { files: [{ uri: 'u', name: 'a', type: 'x' }] };
    expect(() => mockUpload({}, one)).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    expect(() => mockUpload({ dir: 'D:\\Projects' }, { files: [] })).toThrow(expect.objectContaining({ code: 'no_file' }));
    expect(() => mockUpload({ dir: 'C:\\Windows\\System32' }, one)).toThrow(expect.objectContaining({ code: 'protected_folder' }));
    expect(() => mockUpload({ dir: 'D:\\Nope' }, one)).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(() => mockUpload({ dir: 'D:\\System Volume Information' }, one)).toThrow(expect.objectContaining({ code: 'access_denied' }));
  });

  test('numberedName', () => {
    const taken = new Set(['a.txt', 'a (1).txt', 'readme']);
    expect(numberedName('a.txt', (n) => taken.has(n))).toBe('a (2).txt');
    expect(numberedName('readme', (n) => taken.has(n))).toBe('readme (1)');
    expect(numberedName('b.txt', (n) => taken.has(n))).toBe('b.txt');
  });
});

describe('download helpers', () => {
  const entry = { name: 'a.pdf', path: 'D:\\X\\a.pdf', size: 10, modifiedAt: '2026-12-01T10:00:00.000Z' };

  test('cache key: same version → same key (path case-insensitive); new size or date → new key', () => {
    expect(cacheKey(entry)).toBe(cacheKey({ ...entry, path: 'd:\\x\\A.PDF' }));
    expect(cacheKey(entry)).not.toBe(cacheKey({ ...entry, size: 11 }));
    expect(cacheKey(entry)).not.toBe(cacheKey({ ...entry, modifiedAt: '2026-12-02T10:00:00.000Z' }));
    expect(cacheKey(entry)).toMatch(/^[a-z0-9]+$/);
  });

  test('local names keep the file name, minus URI-special characters', () => {
    expect(localName('invoice 2026.pdf')).toBe('invoice 2026.pdf');
    expect(localName('a#b%c?.txt')).toBe('a_b_c_.txt');
    expect(localName('..')).toBe('file');
    expect(localName('  ')).toBe('file');
  });

  test('status in download errors → words', () => {
    // The exact expo-file-system 58 iOS messages (FileSystemDownloadTask.swift / FileSystemDownload.swift).
    expect(downloadStatus(new Error('Unable to download a file: server returned HTTP 404'))).toBe(404);
    expect(downloadStatus(new Error('Unable to download a file: response has status 403'))).toBe(403);
    expect(downloadStatus(new Error('Unable to download a file: server returned HTTP 503'))).toBe(503);
    expect(downloadStatus(new Error('HTTP 503'))).toBe(503);
    expect(downloadStatus(new Error('offline'))).toBeNull();
    expect(downloadStatus('Response code: 401')).toBe(401);
    expect(downloadErrorMessage(new Error('status 401'))).toMatch(/no longer paired/);
    expect(downloadErrorMessage(new Error('status 503'), 'LAPTOP')).toBe('The drive on LAPTOP isn’t responding. Try again.');
    expect(downloadErrorMessage(new Error('status 500'), 'LAPTOP')).toBe('Something went wrong on LAPTOP. Try again.');
  });

  test('abort detection', () => {
    const c = new AbortController();
    c.abort();
    expect(isAbortError(new Error('x'), c.signal)).toBe(true);
    expect(isAbortError(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(true);
    expect(isAbortError({ code: 'ERR_CANCELED' })).toBe(true);
    expect(isAbortError(new Error('x'))).toBe(false);
  });

  test('what previews inline', () => {
    expect(canPreviewImage({ type: 'file', ext: 'heic', size: 3_000_000 })).toBe(true);
    expect(canPreviewImage({ type: 'file', ext: 'png', size: 50_000_000 })).toBe(false);
    expect(canPreviewImage({ type: 'file', ext: 'tiff', size: 1_000 })).toBe(false);
    expect(canPlayVideo({ type: 'file', ext: 'mov', size: 1 })).toBe(true);
    expect(canPlayVideo({ type: 'file', ext: 'mkv', size: 1 })).toBe(false);
    expect(canPlayVideo({ type: 'file', ext: 'mp4', size: 0 })).toBe(false);
  });
});

describe('menu', () => {
  const actions = { onSort: jest.fn(), onToggleHidden: jest.fn(), onCopyPath: jest.fn() };

  test('upload items come first when the screen can upload; disabled while uploading', () => {
    const up = jest.fn();
    const sections = moreMenuSections(DEFAULT_PREFS, { ...actions, onUploadPhotos: up, onUploadFiles: jest.fn() });
    expect(sections[0].items.map((i) => i.title)).toEqual(['Upload photos', 'Upload files']);
    sections[0].items[0].onPress();
    expect(up).toHaveBeenCalled();
    const busy = moreMenuSections(DEFAULT_PREFS, { ...actions, onUploadPhotos: up, onUploadFiles: jest.fn(), uploading: true });
    expect(busy[0].items.every((i) => i.disabled && i.subtitle === 'An upload is running')).toBe(true);
    expect(moreMenuSections(DEFAULT_PREFS, actions).map((s) => s.key)).toEqual(['sort', 'view', 'path']);
  });
});
