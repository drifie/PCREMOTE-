import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { FileBrowser, linkBucket, nodeFs, type FsApi, type LstatLike, type StatLike } from './browser.ts';
import { DriveGate, isNotResponding } from './drive-gate.ts';
import { ApiError } from './errors.ts';
import type { HiddenReader } from './hidden.ts';
import { validateWindowsPath } from './paths.ts';

let root = '';

function hiddenOf(names: string[]): HiddenReader & { calls: string[] } {
  const calls: string[] = [];
  const set = new Set(names.map((n) => n.toLowerCase()));
  return {
    calls,
    read: async (dir) => (calls.push(dir), set),
    clear() {},
  };
}

function browser(opts: Partial<ConstructorParameters<typeof FileBrowser>[0]> = {}) {
  return new FileBrowser({
    hidden: hiddenOf([]),
    drives: async () => [],
    knownFolders: async () => [],
    ...opts,
  });
}

const apiError = (status: number, code: string) => (err: unknown) =>
  err instanceof ApiError && err.statusCode === status && err.code === code;

before(async () => {
  root = validateWindowsPath(await mkdtemp(join(tmpdir(), 'pcr-files-browser-')));
  await mkdir(join(root, 'Photos'));
  await mkdir(join(root, 'archive'));
  await writeFile(join(root, 'big.bin'), Buffer.alloc(5000));
  await writeFile(join(root, 'Notes.TXT'), 'hello');
  await writeFile(join(root, 'empty'), '');
  await writeFile(join(root, '.secret.ini'), 'x');
  await writeFile(join(root, 'Photos', 'a.jpg'), 'x');
  const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
  await utimes(join(root, 'big.bin'), t(1), t(1));
  await utimes(join(root, 'Notes.TXT'), t(3), t(3));
  await utimes(join(root, 'empty'), t(2), t(2));
  await utimes(join(root, '.secret.ini'), t(4), t(4));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test('list: folders first, natural name order, entry shape', async () => {
  const b = browser({ hidden: hiddenOf(['.secret.ini']) });
  const res = await b.list({ path: root });
  assert.equal(res.path, root);
  assert.equal(res.parent, validateWindowsPath(join(root, '..')));
  assert.deepEqual(res.items.map((i) => i.name), ['archive', 'Photos', 'big.bin', 'empty', 'Notes.TXT']);
  assert.equal(res.total, 5);
  assert.equal(res.nextCursor, null);
  const notes = res.items.find((i) => i.name === 'Notes.TXT')!;
  assert.deepEqual(notes, {
    name: 'Notes.TXT',
    path: `${root}\\Notes.TXT`,
    type: 'file',
    size: 5,
    modifiedAt: '2026-01-01T00:00:03.000Z',
    ext: 'txt',
    hidden: false,
  });
  const photos = res.items.find((i) => i.name === 'Photos')!;
  assert.equal(photos.type, 'dir');
  assert.equal(photos.size, null);
  assert.equal(photos.ext, '');
});

test('list: hidden entries only with showHidden', async () => {
  const b = browser({ hidden: hiddenOf(['.SECRET.INI']) });
  const shown = await b.list({ path: root, showHidden: true });
  assert.equal(shown.total, 6);
  assert.equal(shown.items.find((i) => i.name === '.secret.ini')?.hidden, true);
  const hidden = await b.list({ path: root });
  assert.equal(hidden.items.some((i) => i.name === '.secret.ini'), false);
});

test('list: sort by date and size (default desc), explicit order', async () => {
  const b = browser();
  const byDate = await b.list({ path: root, sort: 'date' });
  assert.deepEqual(byDate.items.filter((i) => i.type === 'file').map((i) => i.name), ['.secret.ini', 'Notes.TXT', 'empty', 'big.bin']);
  const bySize = await b.list({ path: root, sort: 'size', order: 'asc' });
  assert.deepEqual(bySize.items.filter((i) => i.type === 'file').map((i) => i.name), ['empty', '.secret.ini', 'Notes.TXT', 'big.bin']);
  assert.equal(bySize.items[0]!.type, 'dir');
});

test('list: paging with cursor returns every entry once', async () => {
  const b = browser();
  const names: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await b.list({ path: root, limit: 2, showHidden: true, ...(cursor ? { cursor } : {}) });
    names.push(...page.items.map((i) => i.name));
    cursor = page.nextCursor ?? undefined;
    pages++;
  } while (cursor && pages < 10);
  assert.equal(pages, 3);
  assert.deepEqual(names, ['archive', 'Photos', '.secret.ini', 'big.bin', 'empty', 'Notes.TXT']);
});

test('list: cursor from another sort or garbage → 400 invalid_cursor', async () => {
  const b = browser();
  const page = await b.list({ path: root, limit: 1 });
  await assert.rejects(b.list({ path: root, sort: 'date', cursor: page.nextCursor! }), apiError(400, 'invalid_cursor'));
  await assert.rejects(b.list({ path: root, cursor: '!!!' }), apiError(400, 'invalid_cursor'));
});

test('list: limit is clamped', async () => {
  const b = browser();
  assert.equal((await b.list({ path: root, limit: 0 })).items.length, 1);
  assert.equal((await b.list({ path: root, limit: 99_999 })).items.length, 6);
});

test('list: accepts forward slashes / lower-case drive and normalizes', async () => {
  const b = browser();
  const res = await b.list({ path: `${root.toLowerCase().slice(0, 1)}${root.slice(1).replaceAll('\\', '/')}/Photos/` });
  assert.equal(res.path, `${root}\\Photos`);
  assert.deepEqual(res.items.map((i) => i.path), [`${root}\\Photos\\a.jpg`]);
});

test('list: errors — missing (404), file (400), invalid path (400)', async () => {
  const b = browser();
  await assert.rejects(b.list({ path: `${root}\\nope` }), apiError(404, 'not_found'));
  await assert.rejects(b.list({ path: `${root}\\Notes.TXT` }), apiError(400, 'not_a_directory'));
  await assert.rejects(b.list({ path: '\\\\server\\share' }), apiError(400, 'invalid_path'));
  await assert.rejects(b.list({ path: 'relative\\dir' }), apiError(400, 'invalid_path'));
  await assert.rejects(b.list({ path: '\\\\?\\C:\\' }), apiError(400, 'invalid_path'));
});

/**
 * In-memory fs. `tree` = what stat (follows links) returns; `links` = symlink/junction entries and
 * where they point (lstat reports them as links, readlink returns the target).
 */
function fakeFs(
  tree: Record<string, StatLike | Error>,
  dirs: Record<string, string[] | Error>,
  links: Record<string, string> = {},
): FsApi & { readdirCalls: number } {
  const statOf = async (p: string) => {
    const v = tree[p];
    if (!v) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    if (v instanceof Error) throw v;
    return v;
  };
  const api = {
    readdirCalls: 0,
    stat: statOf,
    async lstat(p: string) {
      if (links[p] !== undefined) return { ...linkStat, isSymbolicLink: () => true };
      const v = await statOf(p);
      return { isDirectory: () => v.isDirectory(), size: v.size, mtimeMs: v.mtimeMs, birthtimeMs: v.birthtimeMs, isSymbolicLink: () => false };
    },
    async readlink(p: string) {
      const t = links[p];
      if (t === undefined) throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
      return t;
    },
    async readdir(p: string) {
      api.readdirCalls++;
      const v = dirs[p];
      if (!v) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      if (v instanceof Error) throw v;
      return v;
    },
  };
  return api;
}

const linkStat: StatLike = { isDirectory: () => false, size: 0, mtimeMs: 1, birthtimeMs: 0 };
const dirStat = (mtimeMs = 1): StatLike => ({ isDirectory: () => true, size: 0, mtimeMs, birthtimeMs: 0 });
const fileStat = (size: number, mtimeMs = 1): StatLike => ({ isDirectory: () => false, size, mtimeMs, birthtimeMs: 0 });
const errno = (code: string) => Object.assign(new Error(`${code}: secret internal detail`), { code });

test('list: unreadable entries and names the API cannot address are skipped, not fatal', async () => {
  const fs = fakeFs(
    {
      'D:\\': dirStat(),
      'D:\\ok.txt': fileStat(1),
      'D:\\locked.sys': errno('EBUSY'),
      'D:\\denied': errno('EPERM'),
      'D:\\nul': fileStat(0),
      'D:\\trailing.': fileStat(0),
    },
    { 'D:\\': ['ok.txt', 'locked.sys', 'denied', 'broken-link', 'nul', 'trailing.'] },
  );
  const res = await browser({ fs }).list({ path: 'd:\\' });
  assert.equal(res.parent, null);
  assert.deepEqual(res.items.map((i) => i.path), ['D:\\ok.txt']);
});

test('list: folder we may not read → 403 access_denied without leaking the system message', async () => {
  const fs = fakeFs({ 'C:\\Users\\x\\Application Data': dirStat() }, { 'C:\\Users\\x\\Application Data': errno('EPERM') });
  await assert.rejects(browser({ fs }).list({ path: 'C:\\Users\\x\\Application Data' }), (err: unknown) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.statusCode, 403);
    assert.equal(err.code, 'access_denied');
    assert.doesNotMatch(err.message, /secret internal detail/);
    return true;
  });
  const fs2 = fakeFs({ 'C:\\x': errno('EACCES') }, {});
  await assert.rejects(browser({ fs: fs2 }).list({ path: 'C:\\x' }), apiError(403, 'access_denied'));
  const fs3 = fakeFs({ 'C:\\x': errno('EIO') }, {});
  await assert.rejects(browser({ fs: fs3 }).list({ path: 'C:\\x' }), apiError(500, 'internal_error'));
});

test('list: entries are cached briefly for paging and refreshed when the folder changes', async () => {
  let now = 0;
  const tree: Record<string, StatLike> = { 'E:\\d': dirStat(1), 'E:\\d\\a': fileStat(1) };
  const fs = fakeFs(tree, { 'E:\\d': ['a'] });
  const b = browser({ fs, now: () => now, listCacheTtlMs: 1000 });
  await b.list({ path: 'E:\\d' });
  await b.list({ path: 'e:/d/' });
  assert.equal(fs.readdirCalls, 1);
  tree['E:\\d'] = dirStat(2); // folder mtime changed
  await b.list({ path: 'E:\\d' });
  assert.equal(fs.readdirCalls, 2);
  now = 1000; // TTL passed
  await b.list({ path: 'E:\\d' });
  assert.equal(fs.readdirCalls, 3);
  b.clear();
  await b.list({ path: 'E:\\d' });
  assert.equal(fs.readdirCalls, 4);
});

test('list: next-page (cursor) requests reuse the snapshot longer than first-page requests', async () => {
  let now = 0;
  const tree: Record<string, StatLike> = { 'E:\\p': dirStat(1), 'E:\\p\\a': fileStat(1), 'E:\\p\\b': fileStat(1), 'E:\\p\\c': fileStat(1) };
  const fs = fakeFs(tree, { 'E:\\p': ['a', 'b', 'c'] });
  const b = browser({ fs, now: () => now, listCacheTtlMs: 5_000, pageCacheTtlMs: 60_000 });
  const p1 = await b.list({ path: 'E:\\p', limit: 1 });
  now = 30_000; // slow scrolling: past the first-page TTL
  const p2 = await b.list({ path: 'E:\\p', limit: 1, cursor: p1.nextCursor! });
  assert.deepEqual(p2.items.map((i) => i.name), ['b']);
  assert.equal(fs.readdirCalls, 1);
  await b.list({ path: 'E:\\p', limit: 1 }); // a fresh first page re-reads
  assert.equal(fs.readdirCalls, 2);
  now = 30_000 + 60_000; // even paging re-reads after the paging TTL
  await b.list({ path: 'E:\\p', limit: 1, cursor: p1.nextCursor! });
  assert.equal(fs.readdirCalls, 3);
});

test('list: concurrent requests for one uncached folder share a single scan', async () => {
  const tree: Record<string, StatLike> = { 'E:\\c': dirStat(1), 'E:\\c\\a': fileStat(1) };
  let statCalls = 0;
  const base = fakeFs(tree, { 'E:\\c': ['a'] });
  const fs: FsApi & { readdirCalls: number } = Object.assign(base, {
    stat: ((orig) => async (p: string) => (statCalls++, orig(p)))(base.stat.bind(base)),
    lstat: ((orig) => async (p: string) => (statCalls++, orig(p)))(base.lstat.bind(base)),
  });
  const b = browser({ fs });
  const results = await Promise.all([b.list({ path: 'E:\\c' }), b.list({ path: 'e:/c' }), b.list({ path: 'E:\\c', sort: 'size' })]);
  assert.ok(results.every((r) => r.items.length === 1));
  assert.equal(fs.readdirCalls, 1);
  assert.equal(statCalls, 3 + 1); // 3 folder stats (one per request) + 1 entry lstat
});

test('list: cache evicts expired snapshots and is capped by total rows', async () => {
  let now = 0;
  const tree: Record<string, StatLike> = {};
  const dirs: Record<string, string[]> = {};
  for (const d of ['A', 'B', 'C']) {
    tree[`E:\\${d}`] = dirStat(1);
    dirs[`E:\\${d}`] = ['1', '2', '3'];
    for (const n of dirs[`E:\\${d}`]!) tree[`E:\\${d}\\${n}`] = fileStat(1);
  }
  const fs = fakeFs(tree, dirs);
  const b = browser({ fs, now: () => now, listCacheMaxRows: 6, listCacheTtlMs: 1000, pageCacheTtlMs: 1000 });
  await b.list({ path: 'E:\\A' });
  await b.list({ path: 'E:\\B' });
  await b.list({ path: 'E:\\C' }); // 9 rows > 6 → A (oldest) evicted
  assert.equal(fs.readdirCalls, 3);
  await b.list({ path: 'E:\\C' });
  await b.list({ path: 'E:\\B' });
  assert.equal(fs.readdirCalls, 3);
  await b.list({ path: 'E:\\A' });
  assert.equal(fs.readdirCalls, 4);

  // One snapshot bigger than the cap is still kept (paging must work), alone.
  const b2 = browser({ fs, listCacheMaxRows: 2 });
  await b2.list({ path: 'E:\\A' });
  await b2.list({ path: 'E:\\A' });
  assert.equal(fs.readdirCalls, 5);
});

test('list: a slow hidden probe delays the listing at most hiddenWaitMs, and that result is not cached', async () => {
  let reads = 0;
  const hidden: HiddenReader = {
    read: (_dir) => {
      reads++;
      return reads === 1 ? new Promise<ReadonlySet<string>>(() => {}) : Promise.resolve(new Set(['.secret.ini']));
    },
    clear() {},
  };
  const b = browser({ hidden, hiddenWaitMs: 30 });
  const started = Date.now();
  const first = await b.list({ path: root });
  assert.ok(Date.now() - started < 2000);
  assert.equal(first.total, 6); // hidden flags unknown → shown
  const second = await b.list({ path: root });
  assert.equal(second.total, 5); // re-read with the real flags (the first wasn't cached)
  assert.equal(reads, 2);
});

/** Calls on paths matching `hangOn` never finish (stat/lstat/readlink); `hangFollow` = only stat (following a link) hangs. */
function hangingFs(hangOn: (p: string) => boolean, base: FsApi, hangFollow: (p: string) => boolean = () => false): FsApi & { calls: number } {
  const never = <T>() => new Promise<T>(() => {});
  const api = {
    calls: 0,
    stat: (p: string) => (api.calls++, hangOn(p) || hangFollow(p) ? never<StatLike>() : base.stat(p)),
    lstat: (p: string) => (api.calls++, hangOn(p) ? never<LstatLike>() : base.lstat(p)),
    readlink: (p: string) => (api.calls++, hangOn(p) ? never<string>() : base.readlink(p)),
    readdir: (p: string) => (api.calls++, base.readdir(p)),
  };
  return api;
}

test('list/stat: a dead drive → 503 drive_not_responding, then refused at once without new fs calls', async () => {
  const fs = hangingFs((p) => p.startsWith('F:'), fakeFs({}, {}));
  const b = browser({ fs, gate: new DriveGate({ timeoutMs: 30 }) });
  await assert.rejects(b.list({ path: 'F:\\share' }), apiError(503, 'drive_not_responding'));
  assert.equal(fs.calls, 1);
  // Refused without touching the drive again.
  await assert.rejects(b.list({ path: 'F:\\share' }), apiError(503, 'drive_not_responding'));
  await assert.rejects(b.stat('F:\\share\\x.txt'), apiError(503, 'drive_not_responding'));
  assert.equal(fs.calls, 1);
});

test('list: a drive that dies mid-listing fails the listing instead of returning a partial one', async () => {
  const base = fakeFs({ 'H:\\d': dirStat(), 'H:\\d\\a': fileStat(1) }, { 'H:\\d': ['a', 'b'] });
  const fs = hangingFs((p) => p === 'H:\\d\\b', base);
  const b = browser({ fs, gate: new DriveGate({ timeoutMs: 30 }) });
  await assert.rejects(b.list({ path: 'H:\\d' }), (err: unknown) => isNotResponding(err));
});

test('list: a link whose target hangs (offline share) is skipped; the folder and its drive stay usable', async () => {
  const base = fakeFs(
    {
      'C:\\Users\\me': dirStat(),
      'C:\\Users\\me\\a.txt': fileStat(3),
      'C:\\Users\\me\\docs': dirStat(), // junction to C:\Docs, target answers
      'C:\\Users\\me\\other.txt': fileStat(1),
    },
    { 'C:\\Users\\me': ['a.txt', 'nas', 'docs'] },
    { 'C:\\Users\\me\\nas': '\\\\nas\\share', 'C:\\Users\\me\\docs': 'C:\\Docs\\' },
  );
  // Only following the link to \\nas\share hangs; the link itself (lstat/readlink) answers.
  const fs = hangingFs(() => false, base, (p) => p === 'C:\\Users\\me\\nas');
  const gate = new DriveGate({ timeoutMs: 60 });
  const b = browser({ fs, gate, linkWaitMs: 20, listCacheTtlMs: 0 });

  const started = Date.now();
  const res = await b.list({ path: 'C:\\Users\\me' });
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(res.items.map((i) => i.name), ['docs', 'a.txt']);
  assert.equal(res.items[0]!.type, 'dir');
  assert.equal(gate.isStuck('C:\\'), false);

  // Past the stuck threshold: only the share's bucket is stuck, never C:.
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(gate.isStuck('C:\\'), false);
  assert.equal(gate.isStuck('', 'link:\\\\nas\\share'), true);
  const again = await b.list({ path: 'C:\\Users\\me' }); // the hung link is refused at once now
  assert.deepEqual(again.items.map((i) => i.name), ['docs', 'a.txt']);
  assert.equal((await b.stat('C:\\Users\\me\\other.txt')).size, 1); // the rest of C: works
});

test('list: broken and unreadable links are skipped', async () => {
  const fs = fakeFs(
    { 'D:\\d': dirStat(), 'D:\\d\\ok.txt': fileStat(1) },
    { 'D:\\d': ['ok.txt', 'dangling'] },
    { 'D:\\d\\dangling': 'D:\\gone' }, // stat of the link → ENOENT
  );
  const res = await browser({ fs }).list({ path: 'D:\\d' });
  assert.deepEqual(res.items.map((i) => i.name), ['ok.txt']);
});

test('list: real junctions (temp dir) — a working one is listed as a folder, a dangling one is skipped', { skip: process.platform !== 'win32' }, async () => {
  const dir = validateWindowsPath(await mkdtemp(join(tmpdir(), 'pcr-files-links-')));
  try {
    await mkdir(join(dir, 'target'));
    await writeFile(join(dir, 'target', 'x.txt'), 'x');
    await symlink(join(dir, 'target'), join(dir, 'works'), 'junction');
    await symlink(join(dir, 'missing'), join(dir, 'dangling'), 'junction');
    const res = await browser().list({ path: dir });
    assert.deepEqual(res.items.map((i) => `${i.name}:${i.type}`), ['target:dir', 'works:dir']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('linkBucket: the bucket is where the link points', () => {
  assert.equal(linkBucket('C:\\a\\l', 'D:\\x'), 'link:D');
  assert.equal(linkBucket('C:\\a\\l', 'd:/x'), 'link:D');
  assert.equal(linkBucket('C:\\a\\l', '\\\\NAS\\Share\\dir'), 'link:\\\\nas\\share');
  assert.equal(linkBucket('C:\\a\\l', '\\\\?\\UNC\\nas\\share\\x'), 'link:\\\\nas\\share');
  assert.equal(linkBucket('C:\\a\\l', '\\??\\UNC\\nas\\share'), 'link:\\\\nas\\share');
  assert.equal(linkBucket('C:\\a\\l', '\\\\?\\E:\\x'), 'link:E');
  assert.equal(linkBucket('C:\\a\\l', '\\??\\F:\\x'), 'link:F');
  assert.equal(linkBucket('C:\\a\\l', '\\\\?\\Volume{1234}\\x'), 'link:volume{1234}');
  assert.equal(linkBucket('C:\\a\\l', '..\\b'), 'link:C');
  assert.equal(linkBucket('E:\\a\\l', '\\root\\x'), 'link:E');
});

test('list: a real "aux.txt" / "con.log" (files on Windows 11) is listed and stat-able', { skip: process.platform !== 'win32' }, async () => {
  const dir = validateWindowsPath(await mkdtemp(join(tmpdir(), 'pcr-files-aux-')));
  try {
    await writeFile(join(dir, 'aux.txt'), 'abc');
    await writeFile(join(dir, 'con.log'), 'x');
    const b = browser();
    const res = await b.list({ path: dir });
    assert.deepEqual(res.items.map((i) => i.name), ['aux.txt', 'con.log']);
    const s = await b.stat(`${dir}\\aux.txt`);
    assert.equal(s.size, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('list: a failing hidden reader never breaks the listing', async () => {
  const hidden: HiddenReader = {
    read: async () => {
      throw new Error('boom');
    },
    clear() {},
  };
  const res = await browser({ hidden }).list({ path: root });
  assert.equal(res.total, 6);
});

test('stat: file, folder, drive root, hidden flag', async () => {
  const hidden = hiddenOf(['.secret.ini']);
  const b = browser({ hidden });
  const s = await b.stat(`${root}\\Notes.TXT`);
  assert.equal(s.name, 'Notes.TXT');
  assert.equal(s.type, 'file');
  assert.equal(s.size, 5);
  assert.equal(s.parent, root);
  assert.equal(s.hidden, false);
  assert.match(s.createdAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal((await b.stat(`${root}\\.secret.ini`)).hidden, true);
  assert.equal((await b.stat(`${root}\\Photos`)).type, 'dir');

  const fs = fakeFs({ 'C:\\': dirStat() }, {});
  const r = await browser({ fs, hidden }).stat('c:/');
  assert.equal(r.name, 'C:');
  assert.equal(r.path, 'C:\\');
  assert.equal(r.parent, null);
  assert.equal(r.hidden, false);
});

test('stat: errors', async () => {
  const b = browser();
  await assert.rejects(b.stat(`${root}\\missing.txt`), apiError(404, 'not_found'));
  await assert.rejects(b.stat('C:\\a.txt:stream'), apiError(400, 'invalid_path'));
  await assert.rejects(b.stat('C:\\x\\CON'), apiError(400, 'invalid_path'));
  const fs = fakeFs({ 'C:\\pagefile.sys': errno('EBUSY') }, {});
  await assert.rejects(browser({ fs }).stat('C:\\pagefile.sys'), apiError(409, 'busy'));
});

test('roots: drives + shortcuts, cached, failures become empty lists', async () => {
  let now = 0;
  let driveCalls = 0;
  let folderCalls = 0;
  const b = browser({
    now: () => now,
    drives: async () => (driveCalls++, [{ name: 'C:', path: 'C:\\', totalBytes: 1, freeBytes: 1 }]),
    knownFolders: async () => (folderCalls++, [{ id: 'desktop', name: 'Desktop', path: 'C:\\Users\\me\\Desktop' }]),
  });
  const r = await b.roots();
  assert.deepEqual(r, {
    drives: [{ name: 'C:', path: 'C:\\', totalBytes: 1, freeBytes: 1 }],
    shortcuts: [{ id: 'desktop', name: 'Desktop', path: 'C:\\Users\\me\\Desktop' }],
  });
  await b.roots();
  assert.equal(driveCalls, 1);
  now = 10_000;
  await b.roots();
  assert.equal(driveCalls, 2);
  assert.equal(folderCalls, 1);

  const failing = browser({
    drives: async () => {
      throw new Error('x');
    },
    knownFolders: async () => {
      throw new Error('y');
    },
  });
  assert.deepEqual(await failing.roots(), { drives: [], shortcuts: [] });
});

test('roots: a failed or incomplete shortcut lookup is retried soon, not cached for the full TTL', async () => {
  let now = 0;
  const desktop = { id: 'desktop' as const, name: 'Desktop', path: 'C:\\Users\\me\\Desktop' };
  const answers: Array<() => Promise<unknown>> = [
    async () => ({ folders: [], complete: false }), // C: not responding
    async () => ({ folders: [desktop], complete: true }),
    async () => {
      throw new Error('boom');
    },
    async () => [desktop],
  ];
  let calls = 0;
  const b = browser({
    now: () => now,
    knownFoldersRetryMs: 1_000,
    knownFoldersTtlMs: 60_000,
    knownFolders: () => answers[calls++]!() as never,
  });
  assert.deepEqual((await b.roots()).shortcuts, []);
  now = 500;
  await b.roots();
  assert.equal(calls, 1); // still within the retry period
  now = 1_000;
  assert.deepEqual((await b.roots()).shortcuts, [desktop]);
  now = 30_000;
  await b.roots();
  assert.equal(calls, 2); // a complete result is kept for the full TTL
  now = 61_000;
  assert.deepEqual((await b.roots()).shortcuts, []); // lookup threw
  now = 62_000;
  assert.deepEqual((await b.roots()).shortcuts, [desktop]);
  assert.equal(calls, 4);
});

test('nodeFs is the real fs (sanity)', async () => {
  assert.equal((await nodeFs.stat(root)).isDirectory(), true);
});

test('list: upload temp files (in progress or left by a crash) are never listed, even with showHidden', async () => {
  const dir = join(root, 'uploads-in-progress');
  await mkdir(dir);
  await writeFile(join(dir, '.pcr-upload-0b6f.part'), 'half');
  await writeFile(join(dir, 'video.mov'), 'done');
  await writeFile(join(dir, 'notes.part'), 'a normal .part file');
  for (const showHidden of [false, true]) {
    const res = await browser().list({ path: dir, showHidden });
    assert.deepEqual(res.items.map((i) => i.name), ['notes.part', 'video.mov']);
    assert.equal(res.total, 2);
  }
});
