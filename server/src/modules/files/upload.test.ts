import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { after, before, beforeEach, test } from 'node:test';
import { ApiError } from './errors.ts';
import { validateWindowsPath } from './paths.ts';
import { isUploadTempName, nodeUploadFs, Uploader, uploadFsError, type UploadFs, type UploaderOptions } from './upload.ts';

let base = '';
let dir = '';
let n = 0;

before(async () => {
  base = validateWindowsPath(await mkdtemp(join(tmpdir(), 'pcr-files-up-')));
});

after(async () => {
  await rm(base, { recursive: true, force: true });
});

beforeEach(async () => {
  dir = join(base, `case${n++}`);
  await mkdir(dir);
});

const errno = (code: string) => Object.assign(new Error(`${code}: system detail`), { code });
const body = (s: string | Buffer) => Readable.from([Buffer.isBuffer(s) ? s : Buffer.from(s)]);

function uploader(opts: Partial<UploaderOptions> = {}) {
  return new Uploader({ protectedFolders: [], maxFileBytes: 1024, renameRetryDelayMs: 1, ...opts });
}

async function rejectsApi(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof ApiError, String(err));
    assert.equal(err.statusCode, status);
    assert.equal(err.code, code);
    return true;
  });
}

async function noTempFiles(d = dir) {
  const left = (await readdir(d)).filter(isUploadTempName);
  assert.deepEqual(left, [], 'no temp files left behind');
}

test('save (rename): new file keeps its name; a taken name gets " (1)", " (2)"', async () => {
  const up = uploader();
  const a = await up.save({ dir, filename: 'photo.jpg', stream: body('one'), conflict: 'rename' });
  assert.equal(a.name, 'photo.jpg');
  assert.equal(a.path, join(dir, 'photo.jpg'));
  assert.equal(a.size, 3);
  assert.equal(a.type, 'file');
  assert.equal(a.ext, 'jpg');
  assert.equal(a.renamed, false);
  assert.equal(a.overwritten, false);
  assert.equal(a.originalName, 'photo.jpg');
  assert.ok(!Number.isNaN(Date.parse(a.modifiedAt)));

  const b = await up.save({ dir, filename: 'photo.jpg', stream: body('two'), conflict: 'rename' });
  assert.equal(b.name, 'photo (1).jpg');
  assert.equal(b.renamed, true);
  const c = await up.save({ dir, filename: 'photo.jpg', stream: body('three'), conflict: 'rename' });
  assert.equal(c.name, 'photo (2).jpg');

  assert.equal(await readFile(join(dir, 'photo.jpg'), 'utf8'), 'one');
  assert.equal(await readFile(join(dir, 'photo (1).jpg'), 'utf8'), 'two');
  assert.equal(await readFile(join(dir, 'photo (2).jpg'), 'utf8'), 'three');
  await noTempFiles();
});

test('save (rename): a FOLDER with the same name is never replaced either', async () => {
  await mkdir(join(dir, 'report.pdf'));
  const r = await uploader().save({ dir, filename: 'report.pdf', stream: body('x'), conflict: 'rename' });
  assert.equal(r.name, 'report (1).pdf');
  await noTempFiles();
});

test('save (fail): taken name → 409 before any data is written', async () => {
  await writeFile(join(dir, 'a.txt'), 'original');
  const stream = new PassThrough();
  let read = false;
  stream.on('data', () => (read = true));
  await rejectsApi(uploader().save({ dir, filename: 'a.txt', stream, conflict: 'fail' }), 409, 'already_exists');
  assert.equal(read, false);
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'original');
  await noTempFiles();
});

test('save (fail): free name is saved', async () => {
  const r = await uploader().save({ dir, filename: 'new.txt', stream: body('hi'), conflict: 'fail' });
  assert.equal(r.name, 'new.txt');
  assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'hi');
});

test('save (fail): a file that appears while uploading is not clobbered (atomic link)', async () => {
  const stream = new PassThrough();
  const p = uploader().save({ dir, filename: 'race.txt', stream, conflict: 'fail' });
  await new Promise((r) => setTimeout(r, 20));
  await writeFile(join(dir, 'race.txt'), 'someone else');
  stream.end('mine');
  await rejectsApi(p, 409, 'already_exists');
  assert.equal(await readFile(join(dir, 'race.txt'), 'utf8'), 'someone else');
  await noTempFiles();
});

test('save (overwrite): replaces a file, never a folder', async () => {
  await writeFile(join(dir, 'b.txt'), 'old');
  const r = await uploader().save({ dir, filename: 'b.txt', stream: body('new!'), conflict: 'overwrite' });
  assert.equal(r.overwritten, true);
  assert.equal(r.size, 4);
  assert.equal(await readFile(join(dir, 'b.txt'), 'utf8'), 'new!');

  const fresh = await uploader().save({ dir, filename: 'c.txt', stream: body('c'), conflict: 'overwrite' });
  assert.equal(fresh.overwritten, false);

  await mkdir(join(dir, 'sub'));
  await rejectsApi(uploader().save({ dir, filename: 'sub', stream: body('x'), conflict: 'overwrite' }), 409, 'is_a_directory');
  await noTempFiles();
});

test('save: names are sanitized and stay inside the folder', async () => {
  const up = uploader();
  const a = await up.save({ dir, filename: '..\\..\\evil.bat', stream: body('x'), conflict: 'rename' });
  assert.equal(a.path, join(dir, 'evil.bat'));
  assert.equal(a.originalName, '..\\..\\evil.bat');
  assert.equal(a.renamed, false);
  const b = await up.save({ dir, filename: 'CON', stream: body('x'), conflict: 'rename' });
  assert.equal(b.name, '_CON');
  const c = await up.save({ dir, filename: 'x.txt:hidden', stream: body('x'), conflict: 'rename' });
  assert.equal(c.name, 'x.txt_hidden');
  const d = await up.save({ dir, filename: undefined, stream: body('x'), conflict: 'rename' });
  assert.equal(d.name, 'upload');
  assert.deepEqual((await readdir(dir)).sort(), ['_CON', 'evil.bat', 'upload', 'x.txt_hidden']);
});

test('save: truncated by the parser or larger than the limit → 413, nothing left behind', async () => {
  await rejectsApi(
    uploader().save({ dir, filename: 'big.bin', stream: body('abc'), conflict: 'rename', truncated: () => true }),
    413,
    'file_too_large',
  );
  await rejectsApi(
    uploader({ maxFileBytes: 2 }).save({ dir, filename: 'big.bin', stream: body('abc'), conflict: 'rename' }),
    413,
    'file_too_large',
  );
  assert.deepEqual(await readdir(dir), []);
});

test('save: an aborted upload removes the temp file and creates nothing', async () => {
  const stream = new PassThrough();
  const p = uploader().save({ dir, filename: 'half.mov', stream, conflict: 'rename' });
  stream.write('part of the data');
  await new Promise((r) => setTimeout(r, 20));
  stream.destroy(Object.assign(new Error('the request was closed'), { code: 'FST_MP_PREMATURE_CLOSE' }));
  await assert.rejects(p);
  assert.deepEqual(await readdir(dir), []);
});

test('save: a sender that stops sending → 408 upload_stalled, temp file removed', async () => {
  const stream = new PassThrough();
  const p = uploader({ idleTimeoutMs: 50 }).save({ dir, filename: 'stalled.mov', stream, conflict: 'rename' });
  stream.write('the first part arrives');
  // …and then nothing more: the stream never ends
  await rejectsApi(p, 408, 'upload_stalled');
  assert.equal(stream.destroyed, true, 'the incoming stream is destroyed');
  assert.deepEqual(await readdir(dir), []);
});

test('save: a slow DISK that keeps writing is not mistaken for a stalled sender', async () => {
  // every write takes 20 ms, the whole file ~200 ms — far longer than the 80 ms idle period, while
  // the sender finished at once; the disk makes progress in every period, so the upload goes on
  const fs: UploadFs = {
    ...nodeUploadFs,
    createWriteStream: (p) => {
      const ws = nodeUploadFs.createWriteStream(p);
      const write = ws._write.bind(ws);
      ws._write = (chunk, enc, cb) => void setTimeout(() => write(chunk, enc, cb), 20);
      ws._writev = undefined; // one chunk per write, like a busy disk taking each in turn
      return ws;
    },
  };
  const chunks = Array.from({ length: 10 }, (_, i) => Buffer.from(String(i)));
  const r = await uploader({ fs, idleTimeoutMs: 80 }).save({ dir, filename: 'slow.bin', stream: Readable.from(chunks), conflict: 'rename' });
  assert.equal(r.size, 10);
  assert.equal(await readFile(join(dir, 'slow.bin'), 'utf8'), '0123456789');
  await noTempFiles();
});

test('save: a DISK that stops writing (data queued, nothing written for a whole period) → 503 drive_not_responding', async () => {
  const fs: UploadFs = {
    ...nodeUploadFs,
    createWriteStream: (p) => {
      const ws = nodeUploadFs.createWriteStream(p);
      ws._write = () => undefined; // the write never comes back, like a pulled USB disk / dead network drive
      ws._writev = undefined;
      return ws;
    },
  };
  const stream = new PassThrough();
  stream.write('data the disk never takes');
  const started = Date.now();
  const p = uploader({ fs, idleTimeoutMs: 50 }).save({ dir, filename: 'stuck.bin', stream, conflict: 'rename' });
  await rejectsApi(p, 503, 'drive_not_responding');
  assert.ok(Date.now() - started < 2000, 'ended instead of hanging');
  assert.equal(stream.destroyed, true, 'the incoming stream is destroyed');
  await new Promise((r) => setTimeout(r, 20));
  await noTempFiles();
});

test('save: empty file is fine', async () => {
  const r = await uploader().save({ dir, filename: 'empty.txt', stream: Readable.from([]), conflict: 'rename' });
  assert.equal(r.size, 0);
  assert.equal(await readFile(join(dir, 'empty.txt'), 'utf8'), '');
});

test('save: a volume without hard links falls back to check + rename', async () => {
  const fs: UploadFs = { ...nodeUploadFs, link: async () => Promise.reject(errno('EPERM')) };
  const up = uploader({ fs });
  const a = await up.save({ dir, filename: 'usb.jpg', stream: body('1'), conflict: 'rename' });
  const b = await up.save({ dir, filename: 'usb.jpg', stream: body('2'), conflict: 'rename' });
  assert.equal(a.name, 'usb.jpg');
  assert.equal(b.name, 'usb (1).jpg');
  assert.equal(await readFile(join(dir, 'usb (1).jpg'), 'utf8'), '2');
  await rejectsApi(up.save({ dir, filename: 'usb.jpg', stream: body('3'), conflict: 'fail' }), 409, 'already_exists');
  await noTempFiles();
});

test('save: FAT32 / exFAT (CreateHardLink → ERROR_INVALID_FUNCTION → EISDIR) falls back to check + rename', async () => {
  let links = 0;
  const fs: UploadFs = { ...nodeUploadFs, link: async () => (links++, Promise.reject(errno('EISDIR'))) };
  const up = uploader({ fs });
  const a = await up.save({ dir, filename: 'stick.jpg', stream: body('1'), conflict: 'rename' });
  const b = await up.save({ dir, filename: 'stick.jpg', stream: body('2'), conflict: 'rename' });
  assert.equal(a.name, 'stick.jpg');
  assert.equal(b.name, 'stick (1).jpg');
  assert.equal(await readFile(join(dir, 'stick.jpg'), 'utf8'), '1');
  assert.equal(await readFile(join(dir, 'stick (1).jpg'), 'utf8'), '2');
  const c = await up.save({ dir, filename: 'new.jpg', stream: body('3'), conflict: 'fail' });
  assert.equal(c.name, 'new.jpg');
  await rejectsApi(up.save({ dir, filename: 'stick.jpg', stream: body('4'), conflict: 'fail' }), 409, 'already_exists');
  // a FOLDER with the name is still never replaced on such a volume
  await mkdir(join(dir, 'album'));
  const d = await up.save({ dir, filename: 'album', stream: body('5'), conflict: 'rename' });
  assert.equal(d.name, 'album (1)');
  assert.ok(links >= 4);
  await noTempFiles();
});

test('save: unexpected link error is reported, temp removed', async () => {
  const fs: UploadFs = { ...nodeUploadFs, link: async () => Promise.reject(errno('EACCES')) };
  await rejectsApi(uploader({ fs }).save({ dir, filename: 'x.txt', stream: body('1'), conflict: 'rename' }), 403, 'access_denied');
  assert.deepEqual(await readdir(dir), []);
});

test('save (rename): gives up after maxRenameAttempts', async () => {
  await writeFile(join(dir, 'f.txt'), '');
  await writeFile(join(dir, 'f (1).txt'), '');
  await rejectsApi(
    uploader({ maxRenameAttempts: 2 }).save({ dir, filename: 'f.txt', stream: body('x'), conflict: 'rename' }),
    409,
    'already_exists',
  );
  await noTempFiles();
});

test('save (overwrite): retries while Windows briefly holds the file, then gives up with 409 busy', async () => {
  await writeFile(join(dir, 'locked.txt'), 'old');
  let calls = 0;
  const flaky: UploadFs = {
    ...nodeUploadFs,
    rename: async (a, b) => {
      if (++calls <= 2) throw errno('EBUSY');
      return nodeUploadFs.rename(a, b);
    },
  };
  const r = await uploader({ fs: flaky }).save({ dir, filename: 'locked.txt', stream: body('new'), conflict: 'overwrite' });
  assert.equal(calls, 3);
  assert.equal(r.overwritten, true);
  assert.equal(await readFile(join(dir, 'locked.txt'), 'utf8'), 'new');

  const stuck: UploadFs = { ...nodeUploadFs, rename: async () => Promise.reject(errno('EBUSY')) };
  await rejectsApi(
    uploader({ fs: stuck, renameRetries: 2 }).save({ dir, filename: 'locked.txt', stream: body('x'), conflict: 'overwrite' }),
    409,
    'busy',
  );
  assert.equal(await readFile(join(dir, 'locked.txt'), 'utf8'), 'new');
  await noTempFiles();
});

test('save: disk full while writing → 507, temp removed', async () => {
  const fs: UploadFs = {
    ...nodeUploadFs,
    createWriteStream: (p) => {
      const ws = nodeUploadFs.createWriteStream(p);
      ws._write = (_chunk, _enc, cb) => cb(errno('ENOSPC'));
      return ws;
    },
  };
  await rejectsApi(uploader({ fs }).save({ dir, filename: 'full.bin', stream: body('data'), conflict: 'rename' }), 507, 'insufficient_storage');
  assert.deepEqual(await readdir(dir), []);
});

test('save: a read-only folder → 403 access_denied', async () => {
  const fs: UploadFs = {
    ...nodeUploadFs,
    // like fs.createWriteStream when opening the file fails
    createWriteStream: () =>
      Object.assign(
        new Writable({
          construct: (cb) => cb(errno('EPERM')),
          write: (_c, _e, cb) => cb(),
        }),
        { bytesWritten: 0 },
      ),
  };
  await rejectsApi(uploader({ fs }).save({ dir, filename: 'x.txt', stream: body('d'), conflict: 'rename' }), 403, 'access_denied');
});

test('prepareDir: validates, requires an existing folder, refuses protected folders', async () => {
  const up = uploader({ protectedFolders: [join(dir, 'guarded')] });
  await mkdir(join(dir, 'guarded', 'inner'), { recursive: true });
  await writeFile(join(dir, 'file.txt'), 'x');
  assert.equal(await up.prepareDir(`${dir}\\.\\`), dir);
  assert.equal(await up.prepareDir(dir.replace(/\\/g, '/')), dir);
  await rejectsApi(up.prepareDir('relative'), 400, 'invalid_path');
  await rejectsApi(up.prepareDir('\\\\server\\share'), 400, 'invalid_path');
  await rejectsApi(up.prepareDir(join(dir, 'missing')), 404, 'not_found');
  await rejectsApi(up.prepareDir(join(dir, 'file.txt')), 400, 'not_a_directory');
  await rejectsApi(up.prepareDir(join(dir, 'guarded')), 403, 'protected_folder');
  await rejectsApi(up.prepareDir(join(dir, 'guarded', 'inner')), 403, 'protected_folder');
});

test('prepareDir: a junction into a protected folder is refused', { skip: process.platform !== 'win32' }, async () => {
  const { symlink } = await import('node:fs/promises');
  await mkdir(join(dir, 'guarded'));
  await symlink(join(dir, 'guarded'), join(dir, 'link'), 'junction');
  const up = uploader({ protectedFolders: [join(dir, 'guarded')] });
  await rejectsApi(up.prepareDir(join(dir, 'link')), 403, 'protected_folder');
});

test('prepareDir: deletes temp files older than 24 h left by a crash, keeps fresh ones and everything else', async () => {
  let now = Date.now();
  const up = uploader({ now: () => now });
  const old = new Date(now - 25 * 3600 * 1000);
  await writeFile(join(dir, '.pcr-upload-old.part'), 'crashed upload');
  await utimes(join(dir, '.pcr-upload-old.part'), old, old);
  await writeFile(join(dir, '.pcr-upload-new.part'), 'upload in progress');
  await writeFile(join(dir, 'old.part'), 'not ours');
  await utimes(join(dir, 'old.part'), old, old);
  await mkdir(join(dir, '.pcr-upload-folder.part'));
  await utimes(join(dir, '.pcr-upload-folder.part'), old, old);

  assert.equal(await up.prepareDir(dir), dir);
  assert.deepEqual((await readdir(dir)).sort(), ['.pcr-upload-folder.part', '.pcr-upload-new.part', 'old.part']);

  // swept at most once an hour per folder
  await writeFile(join(dir, '.pcr-upload-old2.part'), 'x');
  await utimes(join(dir, '.pcr-upload-old2.part'), old, old);
  await up.prepareDir(dir);
  assert.ok((await readdir(dir)).includes('.pcr-upload-old2.part'));
  now += 2 * 3600 * 1000;
  await up.prepareDir(dir);
  assert.deepEqual((await readdir(dir)).sort(), ['.pcr-upload-folder.part', '.pcr-upload-new.part', 'old.part']);
});

test('prepareDir: a failing sweep never fails the upload', async () => {
  const fs: UploadFs = { ...nodeUploadFs, readdir: async () => Promise.reject(errno('EACCES')) };
  assert.equal(await uploader({ fs }).prepareDir(dir), dir);
});

test('save (overwrite): a junction to a folder is a folder → 409 is_a_directory at once', { skip: process.platform !== 'win32' }, async () => {
  const { symlink } = await import('node:fs/promises');
  await mkdir(join(dir, 'real'));
  await symlink(join(dir, 'real'), join(dir, 'linked'), 'junction');
  let renames = 0;
  const fs: UploadFs = { ...nodeUploadFs, rename: async (a, b) => (renames++, nodeUploadFs.rename(a, b)) };
  const started = Date.now();
  await rejectsApi(uploader({ fs }).save({ dir, filename: 'linked', stream: body('x'), conflict: 'overwrite' }), 409, 'is_a_directory');
  assert.equal(renames, 0, 'no rename attempted / retried');
  assert.ok(Date.now() - started < 300);
  // rename mode picks a free name next to it
  const r = await uploader().save({ dir, filename: 'linked', stream: body('y'), conflict: 'rename' });
  assert.equal(r.name, 'linked (1)');
  assert.deepEqual((await readdir(join(dir, 'real'))), []);
  await noTempFiles();
});

test('checkSpace: Content-Length larger than the free space → 507; unknown sizes pass', async () => {
  const fs: UploadFs = { ...nodeUploadFs, freeBytes: async () => 100 };
  const up = uploader({ fs });
  await up.checkSpace(dir, 100);
  await up.checkSpace(dir, undefined);
  await up.checkSpace(dir, Number.NaN);
  await rejectsApi(up.checkSpace(dir, 101), 507, 'insufficient_storage');
  const broken = uploader({ fs: { ...nodeUploadFs, freeBytes: async () => Promise.reject(errno('EIO')) } });
  await broken.checkSpace(dir, 10 ** 15);
  // the real statfs works on the temp folder
  await uploader().checkSpace(dir, 1);
});

test('uploadFsError maps upload-specific codes and never leaks the system text', () => {
  const cases: Array<[string, number, string]> = [
    ['ENOSPC', 507, 'insufficient_storage'],
    ['EEXIST', 409, 'already_exists'],
    ['EISDIR', 409, 'is_a_directory'],
    ['EROFS', 403, 'access_denied'],
    ['EACCES', 403, 'access_denied'],
    ['ENOENT', 404, 'not_found'],
    ['EBUSY', 409, 'busy'],
    ['EIO', 500, 'internal_error'],
  ];
  for (const [code, status, api] of cases) {
    const e = uploadFsError(errno(code), 'C:\\x');
    assert.equal(e.statusCode, status, code);
    assert.equal(e.code, api, code);
    assert.ok(!e.message.includes('system detail'));
  }
});

test('isUploadTempName', () => {
  assert.equal(isUploadTempName('.pcr-upload-123.part'), true);
  assert.equal(isUploadTempName('photo.part'), false);
  assert.equal(isUploadTempName('.pcr-upload-x.jpg'), false);
});
