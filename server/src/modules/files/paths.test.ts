import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ApiError } from './errors.ts';
import {
  baseName,
  checkWindowsPath,
  childPath,
  extensionOf,
  isDriveRoot,
  isPathInside,
  isRealPathInside,
  isReservedName,
  isReservedNameStrict,
  parentOf,
  validateWindowsPath,
} from './paths.ts';

const ok = (raw: string) => {
  const r = checkWindowsPath(raw);
  assert.ok(r.ok, `expected ${JSON.stringify(raw)} to be accepted, got ${r.ok ? '' : r.reason}`);
  return r.path;
};
const bad = (raw: unknown) => {
  const r = checkWindowsPath(raw);
  assert.equal(r.ok, false, `expected ${JSON.stringify(raw)} to be rejected`);
  return r.ok ? '' : r.reason;
};

test('paths: accepts and normalizes drive-absolute paths', () => {
  assert.equal(ok('C:\\'), 'C:\\');
  assert.equal(ok('c:/'), 'C:\\');
  assert.equal(ok('C:\\Users\\Nitin Kumar'), 'C:\\Users\\Nitin Kumar');
  assert.equal(ok('d:/media//photos/'), 'D:\\media\\photos');
  assert.equal(ok('C:\\Users\\.\\me\\..\\you\\'), 'C:\\Users\\you');
  assert.equal(ok('C:\\a\\b\\\\\\'), 'C:\\a\\b');
  assert.equal(ok('C:\\Users\\NITINK~1\\AppData'), 'C:\\Users\\NITINK~1\\AppData');
  assert.equal(ok('C:\\photos\\IMG 001 (copy) #2 & co.jpg'), 'C:\\photos\\IMG 001 (copy) #2 & co.jpg');
  assert.equal(ok('C:\\Ünïcödé\\日本語\\😀.txt'), 'C:\\Ünïcödé\\日本語\\😀.txt');
});

test('paths: ".." can never climb above the drive root', () => {
  assert.equal(ok('C:\\..\\..\\Windows'), 'C:\\Windows');
  assert.equal(ok('C:/a/../../..'), 'C:\\');
});

test('paths: rejects relative and drive-relative paths', () => {
  for (const p of ['Users', '.\\x', '..\\x', '\\Windows', '/etc/passwd', 'C:', 'C:foo', 'C:..\\x', '~/x']) bad(p);
});

test('paths: rejects UNC and device namespaces', () => {
  assert.match(bad('\\\\server\\share\\x'), /UNC/);
  assert.match(bad('//server/share'), /UNC/);
  assert.match(bad('\\/server/share'), /UNC/);
  assert.match(bad('\\\\?\\C:\\Windows'), /device/);
  assert.match(bad('\\\\.\\PhysicalDrive0'), /device/);
  assert.match(bad('//./pipe/x'), /device/);
  assert.match(bad('//?/C:/x'), /device/);
  assert.match(bad('\\??\\C:\\x'), /device/);
});

test('paths: rejects alternate data streams, invalid and control characters', () => {
  assert.match(bad('C:\\a.txt:secret'), /alternate data streams/);
  assert.match(bad('C:\\a.txt::$DATA'), /alternate data streams/);
  for (const ch of ['<', '>', '"', '|', '?', '*']) bad(`C:\\a${ch}b`);
  bad('C:\\a\u0000b');
  bad('C:\\a\nb');
});

test('paths: rejects exact device names and names ending in dot or space', () => {
  for (const p of ['C:\\CON', 'C:\\x\\nul', 'C:\\x\\Aux', 'C:\\COM1', 'C:\\lpt9', 'C:\\x\\conin$', 'C:\\COM¹', 'C:\\nul\\x']) {
    assert.match(bad(p), /reserved/);
  }
  assert.match(bad('C:\\x\\nul.'), /reserved|dot or space/);
  assert.match(bad('C:\\secret.'), /dot or space/);
  assert.match(bad('C:\\dir \\x'), /dot or space/);
  assert.equal(ok('C:\\console\\nullable.txt\\COM10'), 'C:\\console\\nullable.txt\\COM10');
});

test('paths: device name + extension is a normal file on Windows 11 ("aux.txt", "con.log")', () => {
  for (const p of ['C:\\x\\aux.txt', 'C:\\x\\nul.json', 'C:\\con.log', 'C:\\aux.tar.gz', 'C:\\COM1.log', 'C:\\x\\con .txt']) {
    assert.equal(ok(p), p);
  }
});

test('paths: rejects non-strings, empty and overlong input', () => {
  for (const v of [undefined, null, 42, {}, ['C:\\'], '']) bad(v);
  assert.match(bad(`C:\\${'a'.repeat(40_000)}`), /too long/);
});

test('paths: validateWindowsPath throws 400 invalid_path', () => {
  assert.equal(validateWindowsPath('c:\\x\\'), 'C:\\x');
  assert.throws(
    () => validateWindowsPath('\\\\srv\\share'),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'invalid_path',
  );
});

test('paths: isReservedName (exact device names only)', () => {
  assert.equal(isReservedName('CON'), true);
  assert.equal(isReservedName('nul. .'), true);
  assert.equal(isReservedName('LPT¹'), true);
  assert.equal(isReservedName('con .txt'), false);
  assert.equal(isReservedName('Prn.doc'), false);
  assert.equal(isReservedName('aux.txt'), false);
  assert.equal(isReservedName('CONFIG'), false);
  assert.equal(isReservedName('COM'), false);
});

test('paths: isReservedNameStrict (for names about to be created) also rejects device + extension', () => {
  for (const n of ['CON', 'nul.', 'con .txt', 'Prn.doc', 'aux.tar.gz', 'COM1.log']) assert.equal(isReservedNameStrict(n), true, n);
  for (const n of ['CONFIG', 'COM', 'console.log', 'nullable.txt']) assert.equal(isReservedNameStrict(n), false, n);
});

test('paths: helpers (root, parent, name, child, ext)', () => {
  assert.equal(isDriveRoot('C:\\'), true);
  assert.equal(isDriveRoot('C:\\x'), false);
  assert.equal(parentOf('C:\\'), null);
  assert.equal(parentOf('C:\\Users'), 'C:\\');
  assert.equal(parentOf('C:\\Users\\me'), 'C:\\Users');
  assert.equal(baseName('C:\\'), 'C:');
  assert.equal(baseName('C:\\Users\\me'), 'me');
  assert.equal(childPath('C:\\', 'x'), 'C:\\x');
  assert.equal(childPath('C:\\a', 'x'), 'C:\\a\\x');
  assert.equal(extensionOf('photo.JPG'), 'jpg');
  assert.equal(extensionOf('archive.tar.gz'), 'gz');
  assert.equal(extensionOf('.gitignore'), '');
  assert.equal(extensionOf('README'), '');
});

test('paths: isPathInside is case-insensitive and segment-aware', () => {
  assert.equal(isPathInside('C:\\Media\\a.jpg', 'C:\\Media'), true);
  assert.equal(isPathInside('c:\\media', 'C:\\Media'), true);
  assert.equal(isPathInside('C:\\MediaSecret\\a', 'C:\\Media'), false);
  assert.equal(isPathInside('C:\\x', 'C:\\'), true);
  assert.equal(isPathInside('D:\\x', 'C:\\'), false);
  assert.equal(isPathInside('C:\\', 'C:\\Media'), false);
});

test('paths: isRealPathInside follows junctions (real fs, temp dir)', { skip: process.platform !== 'win32' }, async () => {
  const base = validateWindowsPath(await mkdtemp(join(tmpdir(), 'pcr-files-real-')));
  try {
    const allowed = `${base}\\allowed`;
    const outside = `${base}\\outside`;
    await mkdir(`${allowed}\\sub`, { recursive: true });
    await mkdir(outside);
    await symlink(outside, `${allowed}\\escape`, 'junction');
    // Lexically inside, really outside.
    assert.equal(isPathInside(`${allowed}\\escape\\secret.txt`, allowed), true);
    assert.equal(await isRealPathInside(`${allowed}\\escape\\secret.txt`, allowed), false);
    assert.equal(await isRealPathInside(`${allowed}\\escape`, allowed), false);
    // Not-yet-created targets resolve through the nearest existing ancestor.
    assert.equal(await isRealPathInside(`${allowed}\\sub\\new\\file.txt`, allowed), true);
    assert.equal(await isRealPathInside(`${allowed}\\escape\\new\\file.txt`, allowed), false);
    assert.equal(await isRealPathInside(allowed, allowed), true);
    assert.equal(await isRealPathInside(`${outside}\\x`, allowed), false);
    // A missing parent can't confine anything.
    assert.equal(await isRealPathInside(`${base}\\nope\\x`, `${base}\\nope`), false);
    // A dangling junction (target not created yet) is not "missing": following it lexically would
    // approve a path that leaves the folder as soon as the target appears.
    await symlink(`${outside}\\later`, `${allowed}\\link`, 'junction');
    assert.equal(await isRealPathInside(`${allowed}\\link\\x.txt`, allowed), false);
    assert.equal(await isRealPathInside(`${allowed}\\link`, allowed), false);
    await mkdir(`${outside}\\later`);
    assert.equal(await isRealPathInside(`${allowed}\\link\\x.txt`, allowed), false);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('paths: isRealPathInside with an injected realpath (case, \\\\?\\ prefix, errors)', async () => {
  const links: Record<string, string> = {
    'C:\\Media': 'c:\\media\\',
    'C:\\Media\\link': '\\\\?\\D:\\Elsewhere',
    'C:\\Media\\ok.jpg': 'C:\\MEDIA\\ok.jpg',
  };
  const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  const realpath = async (p: string) => {
    const v = links[p];
    if (v === undefined) throw enoent();
    return v;
  };
  // Entries that exist without resolving: a dangling junction.
  const dangling = new Set(['C:\\Media\\dangling']);
  const lstat = async (p: string) => {
    if (links[p] === undefined && !dangling.has(p)) throw enoent();
    return {};
  };
  assert.equal(await isRealPathInside('C:\\Media\\ok.jpg', 'C:\\Media', realpath, lstat), true);
  assert.equal(await isRealPathInside('C:\\Media\\link\\a.jpg', 'C:\\Media', realpath, lstat), false);
  assert.equal(await isRealPathInside('C:\\Media\\new.jpg', 'C:\\Media', realpath, lstat), true);
  assert.equal(await isRealPathInside('C:\\Media\\new\\deeper\\x.jpg', 'C:\\Media', realpath, lstat), true);
  assert.equal(await isRealPathInside('C:\\Other\\x', 'C:\\Media', realpath, lstat), false);
  assert.equal(await isRealPathInside('C:\\Media\\dangling', 'C:\\Media', realpath, lstat), false);
  assert.equal(await isRealPathInside('C:\\Media\\dangling\\x\\y.jpg', 'C:\\Media', realpath, lstat), false);
  const denied = async () => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
  };
  assert.equal(await isRealPathInside('C:\\Media\\x', 'C:\\Media', denied, lstat), false);
  assert.equal(await isRealPathInside('C:\\Media\\x', 'C:\\Media', realpath, denied), false); // lstat denied → not inside
});
