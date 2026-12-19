import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '../errors.ts';
import { normalizeCwd, normalizeText, normalizeTitle } from './validate.ts';

const code = (c: string) => (e: unknown) => e instanceof ApiError && e.statusCode === 400 && e.code === c;

describe('normalizeTitle', () => {
  it('collapses whitespace and trims', () => {
    assert.equal(normalizeTitle('  Fix\n the   bug '), 'Fix the bug');
  });

  it('enforces 1–120 characters counted as code points', () => {
    assert.equal(normalizeTitle('x'.repeat(120)).length, 120);
    assert.equal(normalizeTitle('😀'.repeat(120)), '😀'.repeat(120));
    assert.throws(() => normalizeTitle('x'.repeat(121)), code('invalid_title'));
    assert.throws(() => normalizeTitle('   \n '), code('invalid_title'));
    assert.throws(() => normalizeTitle(''), code('invalid_title'));
    assert.throws(() => normalizeTitle(5), code('invalid_title'));
  });
});

describe('normalizeText', () => {
  it('keeps text exactly as written', () => {
    assert.equal(normalizeText('  line 1\n\n  line 2  '), '  line 1\n\n  line 2  ');
  });

  it('enforces non-blank and ≤50 000 characters', () => {
    assert.equal(normalizeText('a'.repeat(50_000)).length, 50_000);
    assert.equal(normalizeText('😀'.repeat(50_000)).length, 100_000);
    assert.throws(() => normalizeText('a'.repeat(50_001)), code('invalid_text'));
    assert.throws(() => normalizeText(' \n\t'), code('invalid_text'));
    assert.throws(() => normalizeText(null), code('invalid_text'));
  });
});

describe('normalizeCwd', () => {
  it('accepts absolute drive paths and normalizes them', () => {
    assert.equal(normalizeCwd('C:\\Users\\me\\app'), 'C:\\Users\\me\\app');
    assert.equal(normalizeCwd('c:/Users/me/app/'), 'C:\\Users\\me\\app');
    assert.equal(normalizeCwd('C:\\Users\\me\\..\\other'), 'C:\\Users\\other');
    assert.equal(normalizeCwd('D:\\'), 'D:\\');
    assert.equal(normalizeCwd('C:\\Users\\Nitin Kumar\\app'), 'C:\\Users\\Nitin Kumar\\app');
  });

  it('treats null/empty as "no folder"', () => {
    assert.equal(normalizeCwd(undefined), undefined);
    assert.equal(normalizeCwd(null), undefined);
    assert.equal(normalizeCwd('   '), undefined);
  });

  it('rejects UNC, device, relative and malformed paths', () => {
    for (const bad of [
      '\\\\server\\share\\x',
      '\\\\?\\C:\\x',
      '\\\\.\\PhysicalDrive0',
      'relative\\path',
      '..\\up',
      'C:relative',
      '/etc/passwd',
      'C:\\a\u0000b',
      'C:\\a\nb',
      'C:\\a|b',
      'C:\\file.txt:stream',
      `C:\\${'a'.repeat(1100)}`,
      42,
    ]) {
      assert.throws(() => normalizeCwd(bad), code('invalid_cwd'), String(bad));
    }
  });
});
