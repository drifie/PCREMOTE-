import assert from 'node:assert/strict';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { normalizeRoots, scanRoots, type ScanFs } from './scanner.ts';
import { tempMedia } from './test-helpers.ts';

describe('normalizeRoots', () => {
  it('keeps valid absolute paths, normalized', () => {
    assert.deepEqual(normalizeRoots(['C:/Users/me/Pictures/', 'D:\\Videos']).roots, ['C:\\Users\\me\\Pictures', 'D:\\Videos']);
  });
  it('rejects relative, UNC, device and junk entries', () => {
    const r = normalizeRoots(['Pictures', '\\\\server\\share', '\\\\?\\C:\\x', 'C:', 42, '', 'C:\\a\\CON']);
    assert.deepEqual(r.roots, []);
    assert.equal(r.rejected.length, 7);
  });
  it('drops duplicates (case-insensitive) and folders nested in another root', () => {
    const r = normalizeRoots(['C:\\Media', 'c:\\media', 'C:\\Media\\Phone', 'C:\\MediaX']);
    assert.deepEqual(r.roots, ['C:\\Media', 'C:\\MediaX']);
  });
  it('copes with a non-array config value', () => {
    assert.deepEqual(normalizeRoots('C:\\Media').roots, []);
    assert.deepEqual(normalizeRoots(undefined).roots, []);
  });
});

describe('scanRoots (real temp folders)', () => {
  let m: Awaited<ReturnType<typeof tempMedia>>;
  let outside: Awaited<ReturnType<typeof tempMedia>>;
  let junctionOk = true;

  before(async () => {
    m = await tempMedia();
    outside = await tempMedia();
    await m.file('a.jpg');
    await m.file('B.MOV', 'movie', new Date('2020-01-02T03:04:05Z'));
    await m.file('notes.txt');
    await m.file('noext');
    await m.file('trip\\day1\\c.heic');
    await m.file('trip\\d.webm');
    await m.file('.hidden\\e.jpg');
    await m.file('$RECYCLE.BIN\\f.jpg');
    await m.file('.g.jpg');
    await mkdir(join(m.dir, 'folder.jpg')); // a folder with a media extension is not a file
    await outside.file('secret.jpg');
    try {
      await symlink(outside.dir, join(m.dir, 'link'), 'junction');
    } catch {
      junctionOk = false;
    }
  });
  after(async () => {
    await m.cleanup();
    await outside.cleanup();
  });

  it('finds photos and videos recursively with folder, root, size and mtime', async () => {
    const r = await scanRoots([m.dir]);
    const names = r.files.map((f) => f.name).sort();
    assert.deepEqual(names, ['B.MOV', 'a.jpg', 'c.heic', 'd.webm']);
    const mov = r.files.find((f) => f.name === 'B.MOV')!;
    assert.equal(mov.type, 'video');
    assert.equal(mov.ext, 'mov');
    assert.equal(mov.size, 5);
    assert.equal(mov.mtimeMs, Date.parse('2020-01-02T03:04:05Z'));
    assert.equal(mov.root, m.dir);
    assert.equal(mov.folder, m.dir);
    const heic = r.files.find((f) => f.name === 'c.heic')!;
    assert.equal(heic.folder, join(m.dir, 'trip', 'day1'));
    assert.equal(heic.path, join(m.dir, 'trip', 'day1', 'c.heic'));
    assert.equal(r.truncated, false);
    assert.deepEqual(r.unavailableRoots, []);
  });

  it('never follows junctions out of the media folder', async (t) => {
    if (!junctionOk) return t.skip('cannot create junctions here');
    const r = await scanRoots([m.dir]);
    assert.ok(!r.files.some((f) => f.name === 'secret.jpg'));
  });

  it('respects maxDepth', async () => {
    const r = await scanRoots([m.dir], { maxDepth: 1 });
    assert.ok(r.files.some((f) => f.name === 'd.webm'));
    assert.ok(!r.files.some((f) => f.name === 'c.heic'));
  });

  it('stops at maxFiles and says so', async () => {
    const r = await scanRoots([m.dir], { maxFiles: 2 });
    assert.equal(r.files.length, 2);
    assert.equal(r.truncated, true);
  });

  it('at maxFiles, reports the cut-short root and every root after it as incomplete', async () => {
    const r = await scanRoots([m.dir, outside.dir], { maxFiles: 2 });
    assert.equal(r.truncated, true);
    assert.deepEqual(r.incompleteRoots, [m.dir, outside.dir]);
    assert.ok(r.files.every((f) => f.root === m.dir));
    const full = await scanRoots([m.dir, outside.dir]);
    assert.equal(full.truncated, false);
    assert.deepEqual(full.incompleteRoots, []);
  });

  it('reports missing roots as unavailable instead of failing', async () => {
    const missing = join(m.dir, 'does-not-exist');
    const r = await scanRoots([missing, m.dir]);
    assert.deepEqual(r.unavailableRoots, [missing]);
    assert.equal(r.files.length, 4);
  });

  it('stops when aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const r = await scanRoots([m.dir], { signal: ac.signal });
    assert.equal(r.files.length, 0);
  });
});

describe('scanRoots (fake fs)', () => {
  const dirent = (name: string, kind: 'file' | 'dir' | 'link') => ({
    name,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'dir',
    isSymbolicLink: () => kind === 'link',
  });
  const st = (kind: 'file' | 'dir' | 'link', size = 1) => ({
    size,
    mtimeMs: 1000.7,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'dir',
    isSymbolicLink: () => kind === 'link',
  });

  it('skips unreadable folders and files, keeps going', async () => {
    const fs: ScanFs = {
      async readdir(p) {
        if (p === 'C:\\M') return [dirent('locked', 'dir'), dirent('ok.jpg', 'file'), dirent('gone.jpg', 'file')];
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
      async lstat(p) {
        if (p === 'C:\\M') return st('dir');
        if (p.endsWith('gone.jpg')) throw Object.assign(new Error('x'), { code: 'ENOENT' });
        return st('file', 9);
      },
      async stat() {
        return st('dir');
      },
    };
    const r = await scanRoots(['C:\\M'], { fs });
    assert.deepEqual(r.files.map((f) => f.path), ['C:\\M\\ok.jpg']);
    assert.equal(r.files[0]!.mtimeMs, 1000);
    assert.equal(r.skipped, 2);
    // Listed by path, so the library can keep what it knew about them instead of deleting it.
    assert.deepEqual(r.unreadableDirs, ['C:\\M\\locked']);
    assert.deepEqual(r.unreadableFiles, ['C:\\M\\gone.jpg']);
  });

  it('a drive that stops answering: the root is given up (unavailable, partial results dropped), other roots are scanned', async () => {
    const never = new Promise<never>(() => undefined);
    const fs: ScanFs = {
      async readdir(p) {
        if (p === 'Z:\\NAS') return [dirent('a.jpg', 'file'), dirent('deep', 'dir')];
        if (p === 'Z:\\NAS\\deep') return never; // the share went away mid-scan
        return [dirent('ok.jpg', 'file')];
      },
      async lstat(p) {
        return p === 'Z:\\NAS' || p === 'C:\\M' ? st('dir') : st('file');
      },
      async stat() {
        return st('dir');
      },
    };
    const started = Date.now();
    const r = await scanRoots(['Z:\\NAS', 'C:\\M'], { fs, fsTimeoutMs: 30 });
    assert.ok(Date.now() - started < 2000, 'does not hang');
    assert.deepEqual(r.unavailableRoots, ['Z:\\NAS']);
    assert.deepEqual(r.files.map((f) => f.path), ['C:\\M\\ok.jpg']);
    assert.deepEqual(r.unreadableDirs, []);
  });

  it('a drive already stuck in the shared gate is not touched again', async () => {
    const { DriveGate } = await import('../files/index.ts');
    const gate = new DriveGate({ timeoutMs: 20 });
    // Something else (a download, an earlier scan) is hung on Z:.
    void gate.run('Z:\\x', () => new Promise<never>(() => undefined)).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 40));
    let calls = 0;
    const fs: ScanFs = {
      readdir: async () => (calls++, []),
      lstat: async () => (calls++, st('dir')),
      stat: async () => (calls++, st('dir')),
    };
    const r = await scanRoots(['Z:\\NAS'], { fs, gate });
    assert.deepEqual(r.unavailableRoots, ['Z:\\NAS']);
    assert.equal(calls, 0);
  });

  it('accepts reparse-point files that lstat says are plain files (OneDrive placeholders) but not real links', async () => {
    const fs: ScanFs = {
      async readdir() {
        return [dirent('cloud.jpg', 'link'), dirent('real-link.jpg', 'link')];
      },
      async lstat(p) {
        if (p === 'C:\\M') return st('dir');
        return p.endsWith('cloud.jpg') ? st('file') : st('link');
      },
      async stat() {
        return st('dir');
      },
    };
    const r = await scanRoots(['C:\\M'], { fs });
    assert.deepEqual(r.files.map((f) => f.name), ['cloud.jpg']);
  });

  it('treats a root that is a file as unavailable', async () => {
    const fs: ScanFs = {
      readdir: async () => [],
      lstat: async () => st('file'),
      stat: async () => st('file'),
    };
    const r = await scanRoots(['C:\\M'], { fs });
    assert.deepEqual(r.unavailableRoots, ['C:\\M']);
  });
});
