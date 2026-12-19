import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { makeTestContext, type TestContext } from '../../shared/testing.ts';
import { decodeCursor, encodeCursor } from './cursor.ts';
import { MediaError } from './errors.ts';
import { MediaLibrary, type MediaLibraryOptions } from './library.ts';
import { mediaId } from './media-id.ts';
import type { ProbeOutcome } from './probe.ts';
import type { ScanResult, ScannedFile } from './scanner.ts';
import { emptyIndex, type MediaIndexData, type MediaRecord } from './types.ts';

const ROOT = 'C:\\Media';
const OTHER = 'D:\\Phone';

function file(rel: string, mtimeMs: number, opts: { size?: number; root?: string } = {}): ScannedFile {
  const root = opts.root ?? ROOT;
  const path = `${root}\\${rel}`;
  const name = path.slice(path.lastIndexOf('\\') + 1);
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return {
    path,
    name,
    folder: path.slice(0, path.lastIndexOf('\\')),
    root,
    type: ['mp4', 'mov'].includes(ext) ? 'video' : 'photo',
    ext,
    size: opts.size ?? 10,
    mtimeMs,
  };
}

const T = (iso: string) => Date.parse(iso);

describe('MediaLibrary', () => {
  let t: TestContext;
  let files: ScannedFile[];
  let unavailable: string[];
  let unreadableDirs: string[];
  let unreadableFiles: string[];
  let probes: string[];
  let probeImpl: (f: ScannedFile) => Promise<ProbeOutcome>;

  const make = (over: Partial<MediaLibraryOptions> = {}) =>
    new MediaLibrary({
      roots: [ROOT, OTHER],
      store: t.ctx.store<MediaIndexData>('media.index', emptyIndex),
      probe: async (f) => {
        probes.push(f.path);
        return probeImpl(f);
      },
      bus: t.ctx.bus,
      log: t.ctx.log,
      scan: async (): Promise<ScanResult> => ({
        files: [...files],
        truncated: false,
        unavailableRoots: [...unavailable],
        skipped: unreadableDirs.length + unreadableFiles.length,
        unreadableDirs: [...unreadableDirs],
        unreadableFiles: [...unreadableFiles],
      }),
      ...over,
    });

  beforeEach(async () => {
    t = await makeTestContext();
    files = [];
    unavailable = [];
    unreadableDirs = [];
    unreadableFiles = [];
    probes = [];
    probeImpl = async () => ({ ok: true, info: { capturedAt: null, width: 100, height: 50, durationSec: null } });
  });
  afterEach(() => t.cleanup());

  it('indexes, uses the capture date when present, else mtime, newest first', async () => {
    files = [file('old.jpg', T('2020-01-01T00:00:00Z')), file('new.mp4', T('2024-01-01T00:00:00Z')), file('exif.jpg', T('2025-01-01T00:00:00Z'))];
    probeImpl = async (f) =>
      f.name === 'exif.jpg'
        ? { ok: true, info: { capturedAt: new Date('2019-05-05T05:05:05Z'), width: 4032, height: 3024, durationSec: null } }
        : { ok: true, info: { capturedAt: null, width: 1, height: 1, durationSec: f.type === 'video' ? 3 : null } };
    const lib = make();
    const res = await lib.refresh();
    assert.equal(res.count, 3);
    assert.equal(res.added, 3);
    assert.equal(res.probed, 3);
    const page = lib.list();
    assert.deepEqual(page.items.map((r) => r.name), ['new.mp4', 'old.jpg', 'exif.jpg']);
    const exif = page.items[2]!;
    assert.equal(exif.takenAt, '2019-05-05T05:05:05.000Z');
    assert.equal(exif.dateSource, 'capture');
    assert.equal(exif.width, 4032);
    assert.equal(exif.id, mediaId(exif.path));
    assert.equal(page.items[0]!.dateSource, 'modified');
    assert.equal(page.items[0]!.durationSec, 3);
    assert.equal(page.nextCursor, null);
  });

  it('publishes media.index.updated and persists the index', async () => {
    files = [file('a.jpg', 1_600_000_000_000)];
    const lib = make();
    await lib.refresh();
    const ev = t.events.find((e) => e.topic === 'media.index.updated');
    assert.equal((ev?.data as { count: number }).count, 1);
    const stored = await t.ctx.store<MediaIndexData>('media.index', emptyIndex).read();
    assert.equal(stored.items.length, 1);
    assert.ok(stored.refreshedAt);

    // A new library (restart) serves the stored index before any scan.
    const again = make();
    await again.load();
    assert.equal(again.list().items.length, 1);
  });

  it('does not re-probe unchanged files; re-probes changed ones; counts added / removed / changed', async () => {
    files = [file('a.jpg', 1000), file('b.jpg', 2000), file('c.jpg', 3000)];
    const lib = make();
    await lib.refresh();
    assert.equal(probes.length, 3);
    probes = [];
    files = [file('a.jpg', 1000), file('b.jpg', 2500), file('d.jpg', 4000)];
    const res = await lib.refresh();
    assert.deepEqual(probes.sort(), [`${ROOT}\\b.jpg`, `${ROOT}\\d.jpg`]);
    assert.deepEqual([res.added, res.removed, res.changed, res.count], [1, 1, 1, 3]);
    assert.equal(lib.get(mediaId(`${ROOT}\\c.jpg`)), undefined);
  });

  it('a size change alone also counts as changed', async () => {
    files = [file('a.jpg', 1000, { size: 1 })];
    const lib = make();
    await lib.refresh();
    files = [file('a.jpg', 1000, { size: 2 })];
    const res = await lib.refresh();
    assert.equal(res.changed, 1);
    assert.equal(lib.list().items[0]!.size, 2);
  });

  it('keeps items of a root that is temporarily unavailable', async () => {
    files = [file('a.jpg', 1000), file('p.jpg', 2000, { root: OTHER })];
    const lib = make();
    await lib.refresh();
    files = [file('a.jpg', 1000)];
    unavailable = [OTHER];
    const res = await lib.refresh();
    assert.equal(res.removed, 0);
    assert.equal(lib.list().items.length, 2);
    assert.deepEqual(lib.status().roots, [
      { path: ROOT, available: true },
      { path: OTHER, available: false },
    ]);
  });

  it('a scan cut short by the file limit removes nothing it did not reach (no deletion, no thumbnail prune)', async () => {
    files = [file('a.jpg', 1000), file('b.jpg', 2000), file('c.jpg', 3000), file('v.mp4', 4000, { root: OTHER })];
    let pruned: string[] = [];
    const lib = make({ onRefreshed: (l) => void (pruned = [...l.versions().keys()]) });
    await lib.refresh();
    // The limit is hit inside ROOT (only a.jpg — edited — and c.jpg were reached); OTHER is never reached.
    const lim = make({
      onRefreshed: (l) => void (pruned = [...l.versions().keys()]),
      scan: async (): Promise<ScanResult> => ({
        files: [file('a.jpg', 1500, { size: 99 }), file('c.jpg', 3000)],
        truncated: true,
        unavailableRoots: [],
        skipped: 0,
        incompleteRoots: [ROOT, OTHER],
      }),
    });
    const res = await lim.refresh();
    assert.equal(res.truncated, true);
    assert.equal(res.removed, 0);
    assert.equal(res.changed, 1, 'files that were reached are still updated');
    const byName = new Map(lim.list().items.map((r) => [r.name, r]));
    assert.deepEqual([...byName.keys()].sort(), ['a.jpg', 'b.jpg', 'c.jpg', 'v.mp4']);
    assert.equal(byName.get('a.jpg')!.size, 99);
    assert.equal(pruned.length, 4, 'thumbnails of unreached items are kept');
    assert.equal(lim.status().truncated, true);

    // A later complete scan does remove what is really gone.
    const full = make();
    files = [file('a.jpg', 1500, { size: 99 }), file('c.jpg', 3000), file('v.mp4', 4000, { root: OTHER })];
    const after = await full.refresh();
    assert.equal(after.removed, 1);
    assert.equal(full.list().items.length, 3);
  });

  it('keeps items of a sub-folder or file that could not be read this time (no deletion, no thumbnail prune)', async () => {
    files = [file('a.jpg', 1000), file('locked\\b.jpg', 2000), file('locked\\deep\\c.jpg', 3000), file('d.jpg', 4000), file('lockedx\\e.jpg', 5000)];
    const lib = make();
    await lib.refresh();
    files = [file('a.jpg', 1000), file('lockedx\\e.jpg', 5000)];
    unreadableDirs = [`${ROOT}\\LOCKED`];
    unreadableFiles = [`${ROOT}\\d.jpg`];
    probes = [];
    const res = await lib.refresh();
    assert.deepEqual([res.removed, res.unreadable, res.count], [0, 3, 5]);
    assert.equal(probes.length, 0);

    // Readable again and really gone → removed.
    unreadableDirs = [];
    unreadableFiles = [];
    const res2 = await lib.refresh();
    assert.deepEqual([res2.removed, res2.count], [3, 2]);
  });

  it('publishes the scan before probing finishes, checkpoints progress, and a stopped run resumes where it was', async () => {
    files = [];
    for (let i = 0; i < 6; i++) files.push(file(`p${i}.jpg`, 1000 + i));
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let done = 0;
    probeImpl = async (f) => {
      if (done >= 2) await hold; // the first two finish, the rest hang until stop()
      done++;
      return { ok: true, info: { capturedAt: new Date(Date.UTC(2000, 0, 1 + Number(f.name[1]))), width: 1, height: 1, durationSec: null } };
    };
    const lib = make({ probeConcurrency: 1, checkpointMs: 0 });
    const run = lib.refresh();
    run.catch(() => undefined);
    while (done < 2) await new Promise((r) => setTimeout(r, 1));
    const store = t.ctx.store<MediaIndexData>('media.index', emptyIndex);
    const onDisk = async (): Promise<number> => (await store.read()).items.filter((r) => r.probed).length;
    // The checkpoint write is async; under a loaded test run it can take well over a few ms.
    // First wait in memory (no file access): once two are listed, the write holding both has started.
    for (const deadline = Date.now() + 2000; Date.now() < deadline; ) {
      if (lib.list().items.filter((r) => r.probed).length === 2) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    // Then poll the file sparingly: on Windows an open read makes the store's temp-file rename fail
    // (EPERM/EBUSY), and a tight read loop can outlast its ~300 ms retry, so the checkpoint is dropped.
    // A read that races the rename may fail too; it is simply retried.
    for (const deadline = Date.now() + 3000; Date.now() < deadline; ) {
      if ((await onDisk().catch(() => -1)) === 2) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    // Visible right away (placeholders use the modified time), with the two probed ones already in.
    assert.equal(lib.list().items.length, 6);
    assert.equal(lib.list().items.filter((r) => r.probed).length, 2);
    assert.ok(t.events.some((e) => e.topic === 'media.index.progress'));
    assert.equal(await onDisk(), 2, 'progress is on disk');

    lib.stop(); // e.g. the server shuts down mid-refresh
    release();
    await assert.rejects(run, (e: unknown) => e instanceof MediaError && e.code === 'stopped');

    // Restart: only the four unprobed files are probed.
    probes = [];
    probeImpl = async () => ({ ok: true, info: { capturedAt: null, width: 1, height: 1, durationSec: null } });
    const again = make();
    const res = await again.refresh();
    assert.equal(probes.length, 4);
    assert.equal(res.count, 6);
    assert.ok(again.list().items.every((r) => r.probed));
  });

  it('a refresh that hangs past refreshTimeoutMs is abandoned (504) and refreshing clears', async () => {
    files = [file('a.jpg', 1000)];
    const lib = make({ refreshTimeoutMs: 20, scan: () => new Promise<never>(() => undefined) });
    await assert.rejects(lib.refresh(), (e: unknown) => e instanceof MediaError && e.code === 'refresh_timeout' && e.statusCode === 504);
    assert.equal(lib.refreshing, false);
    assert.equal(lib.status().lastError, 'Refresh timed out');
  });

  it('records the video codec; videos stored without one are probed once more for it', async () => {
    files = [file('v.mp4', 1000), file('p.jpg', 2000)];
    probeImpl = async (f) => ({ ok: true, info: { capturedAt: null, width: 1, height: 1, durationSec: 1, codec: f.type === 'video' ? 'prores' : 'mjpeg' } });
    const store = t.ctx.store<MediaIndexData>('media.index', emptyIndex);
    const lib = make();
    await lib.refresh();
    assert.equal(lib.get(mediaId(`${ROOT}\\v.mp4`))?.codec, 'prores');

    // An index written before the codec existed.
    const old = await store.read();
    await store.write({ ...old, items: old.items.map(({ codec: _c, ...r }) => r) });
    probes = [];
    const again = make();
    await again.refresh();
    assert.deepEqual(probes, [`${ROOT}\\v.mp4`]);
    probes = [];
    await again.refresh();
    assert.deepEqual(probes, []);
  });

  it('when ffprobe is missing, falls back to mtime and retries the probe on the next refresh', async () => {
    files = [file('a.jpg', 1000), file('b.jpg', 2000)];
    probeImpl = async () => ({ ok: false, unavailable: true, reason: 'ENOENT' });
    const lib = make({ probeConcurrency: 1 });
    const res = await lib.refresh();
    assert.equal(res.count, 2);
    assert.equal(probes.length, 1, 'stops probing after the first "unavailable"');
    assert.ok(lib.list().items.every((r) => r.dateSource === 'modified' && r.probed === false));

    probes = [];
    probeImpl = async () => ({ ok: true, info: { capturedAt: new Date('2010-01-01T00:00:00Z'), width: null, height: null, durationSec: null } });
    await lib.refresh();
    assert.equal(probes.length, 2);
    assert.ok(lib.list().items.every((r) => r.dateSource === 'capture'));
  });

  it('a per-file probe failure is remembered (no endless retries)', async () => {
    files = [file('broken.jpg', 1000)];
    probeImpl = async () => ({ ok: false, unavailable: false, reason: 'exit 1' });
    const lib = make();
    await lib.refresh();
    assert.equal(lib.list().items[0]!.probed, true);
    probes = [];
    await lib.refresh();
    assert.equal(probes.length, 0);
  });

  it('concurrent refreshes share one run', async () => {
    files = [file('a.jpg', 1000)];
    let scans = 0;
    const lib = make({
      scan: async () => {
        scans++;
        await new Promise((r) => setTimeout(r, 10));
        return { files, truncated: false, unavailableRoots: [], skipped: 0 };
      },
    });
    const [a, b] = await Promise.all([lib.refresh(), lib.refresh()]);
    assert.equal(scans, 1);
    assert.equal(a, b);
    assert.equal(lib.refreshing, false);
  });

  it('a failing scan is reported in status and rethrown', async () => {
    const lib = make({
      scan: async () => {
        throw new Error('disk on fire');
      },
    });
    await assert.rejects(lib.refresh(), /disk on fire/);
    assert.equal(lib.status().lastError, 'Refresh failed');
  });

  it('stop() aborts a running refresh without writing, and refuses new ones', async () => {
    files = [file('a.jpg', 1000)];
    let release: (() => void) | null = null;
    const lib = make({
      scan: async () => {
        await new Promise<void>((r) => (release = r));
        return { files, truncated: false, unavailableRoots: [], skipped: 0 };
      },
    });
    const run = lib.refresh();
    while (!release) await new Promise((r) => setTimeout(r, 1));
    lib.stop();
    (release as () => void)();
    await assert.rejects(run, (e: unknown) => e instanceof MediaError && e.code === 'stopped');
    await assert.rejects(lib.refresh(), (e: unknown) => e instanceof MediaError && e.code === 'stopped');
    const stored = await t.ctx.store<MediaIndexData>('media.index', emptyIndex).read();
    assert.equal(stored.items.length, 0);
  });

  it('onRefreshed runs after each refresh and its errors do not fail the refresh', async () => {
    let calls = 0;
    const lib = make({
      onRefreshed: () => {
        calls++;
        throw new Error('prune failed');
      },
    });
    await lib.refresh();
    assert.equal(calls, 1);
  });

  describe('list()', () => {
    let lib: MediaLibrary;
    beforeEach(async () => {
      files = [];
      for (let i = 0; i < 7; i++) files.push(file(`p${i}.jpg`, 1000 + i));
      files.push(file('trip\\v1.mp4', 5000), file('trip\\sub\\p9.jpg', 6000), file('x.jpg', 1003, { root: OTHER }));
      lib = make();
      await lib.refresh();
    });

    it('pages newest first with a cursor and no duplicates or gaps', async () => {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = lib.list({ limit: 3, ...(cursor ? { cursor } : {}) });
        seen.push(...page.items.map((r) => r.name));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      assert.equal(seen.length, 10);
      assert.equal(new Set(seen).size, 10);
      assert.equal(seen[0], 'p9.jpg');
      assert.equal(seen[1], 'v1.mp4');
    });

    it('breaks ties on equal dates by id', () => {
      const a = lib.list({ limit: 100 }).items;
      const tied = a.filter((r) => Date.parse(r.takenAt) === 1003);
      assert.equal(tied.length, 2);
      assert.ok(tied[0]!.id < tied[1]!.id);
      const first = lib.list({ limit: a.indexOf(tied[0]!) + 1 });
      const rest = lib.list({ cursor: first.nextCursor! });
      assert.equal(rest.items[0]!.id, tied[1]!.id);
    });

    it('a cursor survives the item it points at being removed', async () => {
      const first = lib.list({ limit: 2 });
      const pos = decodeCursor(first.nextCursor!)!;
      files = files.filter((f) => mediaId(f.path) !== pos.id);
      await lib.refresh();
      const rest = lib.list({ cursor: first.nextCursor!, limit: 100 });
      assert.equal(rest.items.length, 8); // 10 items, 2 on the first page, the cursor's own item removed
    });

    it('filters by type', () => {
      assert.deepEqual(lib.list({ type: 'video' }).items.map((r) => r.name), ['v1.mp4']);
      assert.equal(lib.list({ type: 'photo' }).items.length, 9);
      assert.equal(lib.list({ type: 'all' }).items.length, 10);
    });

    it('filters by folder (direct children, or recursive), case-insensitively and normalized', () => {
      assert.deepEqual(lib.list({ folder: 'c:/media/TRIP/' }).items.map((r) => r.name), ['v1.mp4']);
      assert.deepEqual(lib.list({ folder: 'C:\\Media\\trip', recursive: true }).items.map((r) => r.name), ['p9.jpg', 'v1.mp4']);
      assert.equal(lib.list({ folder: OTHER }).items.length, 1);
      assert.equal(lib.list({ folder: 'C:\\Media\\empty' }).items.length, 0);
    });

    it('rejects folders outside the media roots (404) and invalid paths (400)', () => {
      assert.throws(() => lib.list({ folder: 'C:\\Windows' }), (e: unknown) => e instanceof MediaError && e.statusCode === 404);
      assert.throws(() => lib.list({ folder: 'C:\\Media\\..\\Windows' }), (e: unknown) => e instanceof MediaError && e.statusCode === 404);
      assert.throws(() => lib.list({ folder: '\\\\server\\share' }), (e: unknown) => e instanceof MediaError && e.code === 'invalid_path');
      assert.throws(() => lib.list({ folder: 'Media' }), (e: unknown) => e instanceof MediaError && e.code === 'invalid_path');
    });

    it('rejects bad cursors and clamps the limit', () => {
      assert.throws(() => lib.list({ cursor: 'garbage!' }), (e: unknown) => e instanceof MediaError && e.code === 'invalid_cursor');
      assert.equal(lib.list({ limit: 0 }).items.length, 1);
      assert.equal(lib.list({ limit: 10_000 }).items.length, 10);
      const after = lib.list({ cursor: encodeCursor({ t: 0, id: '' }) });
      assert.equal(after.items.length, 0);
    });

    it('summarizes folders newest first with counts and a cover', () => {
      const folders = lib.folders();
      assert.deepEqual(folders.map((f) => f.path), ['C:\\Media\\trip\\sub', 'C:\\Media\\trip', 'C:\\Media', OTHER]);
      const media = folders.find((f) => f.path === ROOT)!;
      assert.deepEqual([media.count, media.photoCount, media.videoCount, media.name], [7, 7, 0, 'Media']);
      assert.equal(media.coverId, mediaId(`${ROOT}\\p6.jpg`));
      assert.equal(lib.status().count, 10);
      assert.equal(lib.status().videoCount, 1);
    });
  });

  it('load() drops stored records that are tampered, malformed or outside the current roots', async () => {
    const good: MediaRecord = {
      id: mediaId(`${ROOT}\\ok.jpg`),
      path: `${ROOT}\\ok.jpg`,
      name: 'ok.jpg',
      folder: ROOT,
      root: ROOT,
      type: 'photo',
      ext: 'jpg',
      size: 1,
      mtimeMs: 1,
      takenAt: '2020-01-01T00:00:00.000Z',
      dateSource: 'modified',
      width: null,
      height: null,
      durationSec: null,
      probed: true,
    };
    const outside = { ...good, path: 'C:\\Windows\\win.ini', id: mediaId('C:\\Windows\\win.ini'), ext: 'jpg' };
    const escaped = { ...good, path: `${ROOT}\\..\\Windows\\x.jpg`, id: mediaId(`${ROOT}\\..\\Windows\\x.jpg`) };
    const wrongId = { ...good, path: `${ROOT}\\b.jpg`, id: good.id };
    const oldRoot = { ...good, path: 'E:\\Old\\a.jpg', root: 'E:\\Old', id: mediaId('E:\\Old\\a.jpg') };
    const badType = { ...good, path: `${ROOT}\\a.exe`, id: mediaId(`${ROOT}\\a.exe`), ext: 'exe' };
    const other = (n: string) => ({ ...good, path: `${ROOT}\\${n}`, id: mediaId(`${ROOT}\\${n}`), name: n });
    const { folder: _f, ...noFolder } = other('nf.jpg');
    const wrongFolder = { ...other('wf.jpg'), folder: 'C:\\Elsewhere' };
    const wrongName = { ...other('wn.jpg'), name: 'x.jpg' };
    const noProbed = { ...other('np.jpg'), probed: 'yes' };
    const badWidth = { ...other('bw.jpg'), width: 'wide' };
    const badCodec = { ...other('bc.jpg'), codec: 42 };
    const store = t.ctx.store<MediaIndexData>('media.index', emptyIndex);
    await store.write({
      version: 1,
      refreshedAt: null,
      items: [good, outside, escaped, wrongId, oldRoot, badType, null as unknown as MediaRecord, ...([noFolder, wrongFolder, wrongName, noProbed, badWidth, badCodec, 7, 'x'] as unknown as MediaRecord[])],
    });
    const lib = make();
    await lib.load();
    assert.deepEqual(lib.list().items.map((r) => r.path), [good.path]);
  });

  it('a broken store never breaks the section: load() resolves and refresh still works', async () => {
    const store = t.ctx.store<MediaIndexData>('media.index', emptyIndex);
    await store.write({ version: 1, refreshedAt: 5 as unknown as string, items: { length: 3 } as unknown as MediaRecord[] });
    files = [file('a.jpg', 1000)];
    const lib = make();
    await lib.load();
    assert.equal(lib.list().items.length, 0);
    assert.equal((await lib.refresh()).count, 1);
  });

  it('load() survives a corrupt store file', async () => {
    const { writeFile } = await import('node:fs/promises');
    const store = t.ctx.store<MediaIndexData>('media.index', emptyIndex);
    await writeFile(store.file, '{not json');
    const lib = make();
    await lib.load();
    assert.equal(lib.list().items.length, 0);
  });
});
