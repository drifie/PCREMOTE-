import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_NAME_LENGTH, numberedName, sanitizeFileName, splitExtension, truncateName } from './filename.ts';
import { checkWindowsPath } from './paths.ts';

test('sanitizeFileName: normal names pass through', () => {
  assert.equal(sanitizeFileName('IMG_0001.HEIC'), 'IMG_0001.HEIC');
  assert.equal(sanitizeFileName('My Report (final).pdf'), 'My Report (final).pdf');
  assert.equal(sanitizeFileName('Привет мир.txt'), 'Привет мир.txt');
  assert.equal(sanitizeFileName('aux.txt'), '_aux.txt');
  assert.equal(sanitizeFileName('.gitignore'), '.gitignore');
});

test('sanitizeFileName: path traversal keeps only the last segment', () => {
  assert.equal(sanitizeFileName('../../Windows/System32/evil.dll'), 'evil.dll');
  assert.equal(sanitizeFileName('..\\..\\evil.bat'), 'evil.bat');
  assert.equal(sanitizeFileName('C:\\Users\\x\\a.txt'), 'a.txt');
  assert.equal(sanitizeFileName('\\\\server\\share\\a.txt'), 'a.txt');
  assert.equal(sanitizeFileName('a/b/'), 'upload');
  assert.equal(sanitizeFileName('..'), 'upload');
  assert.equal(sanitizeFileName('.'), 'upload');
  assert.equal(sanitizeFileName('...'), 'upload');
});

test('sanitizeFileName: Windows-invalid characters become "_"', () => {
  assert.equal(sanitizeFileName('a<b>c:d"e|f?g*h.txt'), 'a_b_c_d_e_f_g_h.txt');
  // ":" would otherwise address an NTFS alternate data stream
  assert.equal(sanitizeFileName('file.txt:Zone.Identifier'), 'file.txt_Zone.Identifier');
});

test('sanitizeFileName: control and invisible bidi characters are removed', () => {
  assert.equal(sanitizeFileName('a\u0000b\u001fc\u007f.txt'), 'abc.txt');
  assert.equal(sanitizeFileName('photo\u202egpj.exe'), 'photogpj.exe');
  assert.equal(sanitizeFileName('\ufeffbom.txt'), 'bom.txt');
  assert.equal(sanitizeFileName('x\r\ny.txt'), 'xy.txt');
});

test('sanitizeFileName: trailing dots / spaces and leading spaces are stripped', () => {
  assert.equal(sanitizeFileName('  name.txt. . '), 'name.txt');
  assert.equal(sanitizeFileName('dir.'), 'dir');
  assert.equal(sanitizeFileName('   '), 'upload');
  assert.equal(sanitizeFileName(''), 'upload');
  assert.equal(sanitizeFileName(undefined), 'upload');
  assert.equal(sanitizeFileName(null, 'file'), 'file');
});

test('sanitizeFileName: reserved device names get a prefix (also with an extension)', () => {
  for (const n of ['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT9', 'CONIN$', 'nul.txt', 'COM1.log', 'con .txt', 'CON.']) {
    const s = sanitizeFileName(n);
    assert.ok(s.startsWith('_'), `${n} → ${s}`);
  }
  assert.equal(sanitizeFileName('nul.txt'), '_nul.txt');
  assert.equal(sanitizeFileName('console.txt'), 'console.txt');
});

test('sanitizeFileName: Unicode is NFC-normalized and lone surrogates dropped', () => {
  assert.equal(sanitizeFileName('Cafe\u0301.jpg'), 'Caf\u00e9.jpg');
  assert.equal(sanitizeFileName('a\ud800b.txt'), 'ab.txt');
});

test('sanitizeFileName: long names are cut to 255 keeping the extension and surrogate pairs', () => {
  const long = `${'a'.repeat(400)}.jpeg`;
  const s = sanitizeFileName(long);
  assert.equal(s.length, MAX_NAME_LENGTH);
  assert.ok(s.endsWith('.jpeg'));
  const emoji = `${'😀'.repeat(200)}.png`; // each emoji = 2 UTF-16 units
  const e = sanitizeFileName(emoji);
  assert.ok(e.length <= MAX_NAME_LENGTH);
  assert.ok(e.endsWith('.png'));
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(e), 'no split surrogate pair');
});

test('sanitizeFileName: every result is a valid single path segment', () => {
  const nasty = ['..\\..\\x', 'C:', 'a:b', 'CON', ' . ', '\\\\?\\C:\\x', 'x/../../y', '<>', '?', 'a'.repeat(300), 'ok.txt '];
  for (const n of nasty) {
    const s = sanitizeFileName(n);
    const r = checkWindowsPath(`C:\\target\\${s}`);
    assert.ok(r.ok, `${JSON.stringify(n)} → ${JSON.stringify(s)}`);
    assert.equal(r.ok && r.path, `C:\\target\\${s}`);
  }
});

test('splitExtension / truncateName / numberedName', () => {
  assert.deepEqual(splitExtension('a.tar.gz'), ['a.tar', '.gz']);
  assert.deepEqual(splitExtension('.env'), ['.env', '']);
  assert.deepEqual(splitExtension('noext'), ['noext', '']);
  assert.deepEqual(splitExtension(`a.${'x'.repeat(40)}`), [`a.${'x'.repeat(40)}`, '']);
  assert.equal(truncateName('abcdef.txt', 8), 'abcd.txt');
  assert.equal(truncateName('short.txt', 255), 'short.txt');
  assert.equal(numberedName('photo.jpg', 1), 'photo (1).jpg');
  assert.equal(numberedName('README', 12), 'README (12)');
  assert.equal(numberedName('.env', 2), '.env (2)');
  const n = numberedName(`${'b'.repeat(255 - 4)}.mp4`, 999);
  assert.equal(n.length, MAX_NAME_LENGTH);
  assert.ok(n.endsWith(' (999).mp4'));
});
