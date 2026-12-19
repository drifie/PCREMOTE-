/**
 * Files · Upload on the iPhone: each picked file is streamed from disk by expo-file-system (URLSession), never built
 * into one in-memory multipart body; picker copies are cleaned up afterwards.
 */
import { onUnpaired } from '@/core/api';
import { ApiError, type ApiClient } from '@/shared/api';
import { runUpload } from './upload/run';
import { uploadErrorMessage } from './upload/report';
import { canStream, discardPicked, sendFile, STAGING_DIR, uploadName, type PickedFile } from './upload/send';

type UploadOpts = {
  uploadType: number;
  fieldName: string;
  mimeType?: string;
  headers: Record<string, string>;
  sessionType: string;
  signal?: AbortSignal;
  onProgress?: (p: { bytesSent: number; totalBytes: number }) => void;
};
type UploadCall = { source: string; url: string; opts: UploadOpts };

/** A tiny in-memory file system behind expo-file-system, with a scriptable native upload. */
const mockFs = {
  files: new Set<string>(),
  dirs: new Set<string>(),
  calls: [] as UploadCall[],
  moves: [] as [string, string][],
  copies: [] as [string, string][],
  answer: (_call: UploadCall): Promise<{ status: number; body: string; headers: Record<string, string> }> =>
    Promise.resolve({ status: 200, body: '{}', headers: {} }),
};

jest.mock('expo-file-system', () => {
  const join = (parts: unknown[]) => parts.map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri)).join('/');
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    create() {
      mockFs.dirs.add(this.uri);
    }
    get exists() {
      return mockFs.dirs.has(this.uri);
    }
    delete() {
      for (const d of [...mockFs.dirs]) if (d === this.uri || d.startsWith(`${this.uri}/`)) mockFs.dirs.delete(d);
      for (const f of [...mockFs.files]) if (f.startsWith(`${this.uri}/`)) mockFs.files.delete(f);
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return mockFs.files.has(this.uri);
    }
    delete() {
      mockFs.files.delete(this.uri);
    }
    async move(to: File) {
      if (!mockFs.files.has(this.uri)) throw new Error('File does not exist');
      mockFs.moves.push([this.uri, to.uri]);
      mockFs.files.delete(this.uri);
      mockFs.files.add(to.uri);
      this.uri = to.uri;
    }
    async copy(to: File) {
      if (!mockFs.files.has(this.uri)) throw new Error('File does not exist');
      mockFs.copies.push([this.uri, to.uri]);
      mockFs.files.add(to.uri);
    }
    upload(url: string, opts: UploadOpts) {
      const call = { source: this.uri, url, opts };
      mockFs.calls.push(call);
      return mockFs.answer(call);
    }
  }
  return { File, Directory, Paths: { cache: new Directory('file:///cache') }, UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 } };
});

const DIR = 'D:\\Projects';
const PICKER = 'file:///cache/ImagePicker';

function realApi(): ApiClient & { upload: jest.Mock } {
  return {
    media: (path: string, query?: Record<string, unknown>) => ({
      uri: `http://laptop.tail1234.ts.net:7420${path}?${new URLSearchParams(query as Record<string, string>).toString()}`,
      headers: { Authorization: 'Bearer tok-1' },
    }),
    upload: jest.fn(),
  } as unknown as ApiClient & { upload: jest.Mock };
}

const photo = (i: number, over: Partial<PickedFile> = {}): PickedFile => ({
  uri: `${PICKER}/5F3A-${i}.heic`,
  name: `IMG_30${i}.HEIC`,
  type: 'image/heic',
  size: 1000,
  media: 'image',
  ...over,
});

const saved = (name: string) => ({ dir: DIR, items: [{ name, path: `${DIR}\\${name}`, type: 'file', size: 1000 }] });

function ok(body: unknown) {
  return Promise.resolve({ status: 200, body: JSON.stringify(body), headers: {} });
}

beforeEach(() => {
  mockFs.files.clear();
  mockFs.dirs.clear();
  mockFs.calls = [];
  mockFs.moves = [];
  mockFs.copies = [];
  mockFs.answer = (call) => ok(saved(call.source.split('/').pop()!));
});

describe('native upload (expo-file-system)', () => {
  test('only for a real PC URL on the phone; web / mock mode keep Core’s upload', async () => {
    expect(canStream(realApi())).toBe(true);
    const mock = { ...realApi(), media: () => ({ uri: '/mock/photos/p1.jpg', headers: {} }) } as unknown as ApiClient & { upload: jest.Mock };
    expect(canStream(mock)).toBe(false);
    mock.upload.mockResolvedValue(saved('a.jpg'));
    mockFs.files.add(photo(1).uri);
    await sendFile(mock, photo(1), DIR);
    expect(mock.upload).toHaveBeenCalledWith('/api/files/upload', [{ uri: photo(1).uri, name: 'IMG_301.HEIC', type: 'image/heic' }], expect.objectContaining({ query: { dir: DIR, conflict: 'rename' } }));
    expect(mockFs.calls).toHaveLength(0);
  });

  test('streams from disk: multipart "file" part, auth + JSON headers, background session, progress, parsed answer', async () => {
    const api = realApi();
    mockFs.files.add(photo(1).uri);
    mockFs.answer = (call) => {
      call.opts.onProgress?.({ bytesSent: 250, totalBytes: 1000 });
      call.opts.onProgress?.({ bytesSent: 0, totalBytes: 0 });
      return ok(saved('IMG_301.HEIC'));
    };
    const progress: number[] = [];
    const res = await sendFile(api, photo(1), DIR, { onProgress: (f) => progress.push(f) });
    expect(api.upload).not.toHaveBeenCalled();
    expect(mockFs.calls).toHaveLength(1);
    const { url, opts } = mockFs.calls[0];
    expect(url).toBe('http://laptop.tail1234.ts.net:7420/api/files/upload?dir=D%3A%5CProjects&conflict=rename');
    expect(opts).toMatchObject({
      uploadType: 1,
      fieldName: 'file',
      mimeType: 'image/heic',
      sessionType: 'background',
      headers: { Accept: 'application/json', Authorization: 'Bearer tok-1' },
    });
    expect(progress).toEqual([0.25, 1]);
    expect(res.items[0].name).toBe('IMG_301.HEIC');
  });

  test('the PC saves the part under the file’s on-disk name, so picker copies are first renamed (moved) to the real name', async () => {
    mockFs.files.add(photo(1).uri);
    await sendFile(realApi(), photo(1), DIR);
    expect(mockFs.moves).toHaveLength(1);
    const [from, to] = mockFs.moves[0];
    expect(from).toBe(photo(1).uri);
    expect(to).toMatch(new RegExp(`^file:///cache/${STAGING_DIR}/[^/]+/IMG_301\\.HEIC$`));
    expect(mockFs.calls[0].source).toBe(to);
    expect(mockFs.copies).toHaveLength(0);
    // The staged copy is gone right after its upload (a 4K video shouldn't wait for the rest).
    expect(mockFs.files.size).toBe(0);
  });

  test('a file already named right is sent as is; a file outside the cache is copied, never moved', async () => {
    const named = photo(1, { uri: 'file:///cache/DocumentPicker/x/contract.pdf', name: 'contract.pdf', type: 'application/pdf' });
    mockFs.files.add(named.uri);
    await sendFile(realApi(), named, DIR);
    expect(mockFs.calls[0].source).toBe(named.uri);
    expect(mockFs.moves).toHaveLength(0);

    const outside = photo(2, { uri: 'file:///var/mobile/Media/DCIM/100APPLE/IMG_0002.HEIC' });
    mockFs.files.add(outside.uri);
    await sendFile(realApi(), outside, DIR);
    expect(mockFs.moves).toHaveLength(0);
    expect(mockFs.copies).toHaveLength(1);
    expect(mockFs.files.has(outside.uri)).toBe(true);
  });

  test('the staged copy keeps the real name ("#", "%", spaces); only what can’t arrive intact is replaced', async () => {
    const hashy = photo(1, { name: 'Invoice #123 (50%).pdf' });
    mockFs.files.add(hashy.uri);
    await sendFile(realApi(), hashy, DIR);
    expect(mockFs.calls[0].source.split('/').pop()).toBe('Invoice #123 (50%).pdf');

    // Separators (the PC keeps only the last segment), the quote (breaks the part header), Windows-forbidden chars.
    const odd = photo(2, { name: 'Report: "Q4"?\\a/b.pdf' });
    mockFs.files.add(odd.uri);
    await sendFile(realApi(), odd, DIR);
    expect(mockFs.calls[1].source.split('/').pop()).toBe('Report_ _Q4___a_b.pdf');

    expect(uploadName('tab\there\u0000.txt')).toBe('tab_here_.txt');
    expect(uploadName('..')).toBe('file');
    expect(uploadName('.')).toBe('file');
    expect(uploadName('   ')).toBe('file');
  });

  test('a file whose on-disk name (URI-encoded) already is the real name is sent as is', async () => {
    const named = photo(1, { uri: 'file:///cache/DocumentPicker/x/Invoice%20%23123%20(50%25).pdf', name: 'Invoice #123 (50%).pdf' });
    mockFs.files.add(named.uri);
    await sendFile(realApi(), named, DIR);
    expect(mockFs.calls[0].source).toBe(named.uri);
    expect(mockFs.moves).toHaveLength(0);
  });

  test('PC errors become ApiErrors (per-file ones skip the file); 401 signs this phone out', async () => {
    const api = realApi();
    for (const i of [1, 2, 3]) mockFs.files.add(photo(i).uri);
    mockFs.answer = (call) =>
      call.source.endsWith('IMG_302.HEIC')
        ? Promise.resolve({ status: 413, body: JSON.stringify({ error: { code: 'file_too_large', message: 'too big' } }), headers: {} })
        : ok(saved(call.source.split('/').pop()!));
    const out = await runUpload(api, [photo(1), photo(2), photo(3)], DIR);
    expect(out.saved.map((s) => s.name)).toEqual(['IMG_301.HEIC', 'IMG_303.HEIC']);
    expect(out.failures).toHaveLength(1);
    expect(out.failures[0].error).toMatchObject({ status: 413, code: 'file_too_large', message: 'too big' });

    const unpaired = jest.fn();
    const off = onUnpaired(unpaired);
    try {
      mockFs.files.add(photo(4).uri);
      mockFs.answer = () => Promise.resolve({ status: 401, body: JSON.stringify({ error: { code: 'unauthorized', message: 'no' } }), headers: {} });
      await expect(sendFile(api, photo(4), DIR)).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
      expect(unpaired).toHaveBeenCalledWith('tok-1');
    } finally {
      off();
    }

    mockFs.files.add(photo(5).uri);
    mockFs.answer = () => Promise.resolve({ status: 507, body: JSON.stringify({ error: { code: 'insufficient_storage', message: 'full' } }), headers: {} });
    const stopped = await runUpload(api, [photo(5), photo(6)], DIR);
    expect(stopped.stoppedBy).toMatchObject({ status: 507, code: 'insufficient_storage' });
    expect(mockFs.calls.filter((c) => c.source.endsWith('IMG_306.HEIC'))).toHaveLength(0);
  });

  test('network failure stops the upload; an unreadable file is skipped; cancel is a cancel, not an error', async () => {
    const api = realApi();
    mockFs.files.add(photo(1).uri);
    mockFs.answer = () => Promise.reject(new Error('Unable to upload a file: The Internet connection appears to be offline.'));
    await expect(sendFile(api, photo(1), DIR)).rejects.toMatchObject({ status: 0, code: 'network' });

    // Missing on disk → can't even be staged → "file" (skipped, the rest still go).
    mockFs.answer = (call) => ok(saved(call.source.split('/').pop()!));
    mockFs.files.add(photo(3).uri);
    const out = await runUpload(api, [photo(2), photo(3)], DIR);
    expect(out.failures).toHaveLength(1);
    expect(out.failures[0]).toMatchObject({ name: 'IMG_302.HEIC', error: expect.objectContaining({ code: 'file' }) });
    expect(out.saved.map((s) => s.name)).toEqual(['IMG_303.HEIC']);

    // The native uploader couldn't write the multipart body to its temp file (a full phone): its own code, file skipped.
    for (const msg of ['Failed to create multipart body', 'Failed to access cache directory for upload temp file']) {
      mockFs.files.add(photo(7).uri);
      mockFs.files.add(photo(8).uri);
      mockFs.answer = (call) => (call.source.endsWith('IMG_307.HEIC') ? Promise.reject(new Error(msg)) : ok(saved(call.source.split('/').pop()!)));
      const full = await runUpload(api, [photo(7), photo(8)], DIR);
      expect(full.failures).toHaveLength(1);
      expect(full.failures[0].error).toMatchObject({ status: 0, code: 'file_prepare' });
      expect(uploadErrorMessage(full.failures[0].error)).toBe('Couldn’t prepare it for upload. Is this iPhone’s storage full?');
      expect(full.saved.map((s) => s.name)).toEqual(['IMG_308.HEIC']);
    }
    // A file that vanished is still "couldn't be read".
    mockFs.files.add(photo(9).uri);
    mockFs.answer = () => Promise.reject(new Error('File does not exist'));
    await expect(sendFile(api, photo(9), DIR)).rejects.toMatchObject({ code: 'file' });
    mockFs.answer = (call) => ok(saved(call.source.split('/').pop()!));

    const abort = new AbortController();
    mockFs.files.add(photo(4).uri);
    mockFs.answer = () => {
      abort.abort();
      const e = new Error('The operation was aborted.');
      e.name = 'AbortError';
      return Promise.reject(e);
    };
    const cancelled = await runUpload(api, [photo(4), photo(5)], DIR, { signal: abort.signal });
    expect(cancelled).toMatchObject({ cancelled: true, stoppedBy: null });
    await expect(sendFile(api, photo(4), DIR, { signal: abort.signal })).rejects.toBeInstanceOf(ApiError);
  });
});

describe('cleanup', () => {
  test('picker copies in the app cache and the staging folder are deleted; library originals are never touched', () => {
    const cached = photo(1);
    const doc = photo(2, { uri: 'file:///cache/DocumentPicker/abc/contract.pdf' });
    const original = photo(3, { uri: 'file:///var/mobile/Media/DCIM/IMG_0003.HEIC' });
    for (const f of [cached, doc, original]) mockFs.files.add(f.uri);
    mockFs.dirs.add(`file:///cache/${STAGING_DIR}`);
    mockFs.dirs.add(`file:///cache/${STAGING_DIR}/k1`);
    mockFs.files.add(`file:///cache/${STAGING_DIR}/k1/IMG_301.HEIC`);
    discardPicked([cached, doc, original, photo(9)]);
    expect([...mockFs.files]).toEqual([original.uri]);
    expect(mockFs.dirs.size).toBe(0);
  });
});
