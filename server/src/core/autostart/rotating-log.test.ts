import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../test-helpers.ts';
import { RotatingLog } from './rotating-log.ts';

test('rotating log: creates the folder, appends, survives reopen (appends to the existing file)', async () => {
  const tmp = await tempDir();
  try {
    const dir = join(tmp.dir, 'logs');
    const a = new RotatingLog({ dir, baseName: 'pc-remote', maxBytes: 1000 });
    a.write('one\n');
    a.write(Buffer.from('two\n'));
    a.write('');
    a.close();
    a.write('after close is ignored\n');
    const b = new RotatingLog({ dir, baseName: 'pc-remote', maxBytes: 1000 });
    b.write('three\n');
    b.close();
    assert.equal(readFileSync(join(dir, 'pc-remote.log'), 'utf8'), 'one\ntwo\nthree\n');
  } finally {
    await tmp.cleanup();
  }
});

test('rotating log: rotates by size and keeps at most `keep` old files (oldest dropped)', async () => {
  const tmp = await tempDir();
  try {
    const log = new RotatingLog({ dir: tmp.dir, baseName: 'pc-remote', maxBytes: 10, keep: 2 });
    for (const l of ['aaaaaaaa\n', 'bbbbbbbb\n', 'cccccccc\n', 'dddddddd\n']) log.write(l);
    log.close();
    assert.deepEqual(readdirSync(tmp.dir).sort(), ['pc-remote.1.log', 'pc-remote.2.log', 'pc-remote.log']);
    assert.equal(readFileSync(join(tmp.dir, 'pc-remote.log'), 'utf8'), 'dddddddd\n');
    assert.equal(readFileSync(join(tmp.dir, 'pc-remote.1.log'), 'utf8'), 'cccccccc\n');
    assert.equal(readFileSync(join(tmp.dir, 'pc-remote.2.log'), 'utf8'), 'bbbbbbbb\n');
  } finally {
    await tmp.cleanup();
  }
});

test('rotating log: a single chunk bigger than the limit is still written whole (never split or lost)', async () => {
  const tmp = await tempDir();
  try {
    const log = new RotatingLog({ dir: tmp.dir, baseName: 'x', maxBytes: 4, keep: 1 });
    log.write('0123456789\n');
    log.write('next\n');
    log.close();
    assert.equal(readFileSync(join(tmp.dir, 'x.1.log'), 'utf8'), '0123456789\n');
    assert.equal(readFileSync(join(tmp.dir, 'x.log'), 'utf8'), 'next\n');
  } finally {
    await tmp.cleanup();
  }
});

test('rotating log: never throws — errors go to onError (e.g. the log folder path is a file)', async () => {
  const tmp = await tempDir();
  try {
    const notADir = join(tmp.dir, 'logs');
    writeFileSync(notADir, 'a file where the folder should be');
    const errors: unknown[] = [];
    const log = new RotatingLog({ dir: notADir, baseName: 'pc-remote', onError: (e) => errors.push(e) });
    assert.doesNotThrow(() => log.write('hello\n'));
    assert.equal(errors.length, 1);
    assert.equal(readFileSync(notADir, 'utf8'), 'a file where the folder should be');
  } finally {
    await tmp.cleanup();
  }
});

test('rotating log: refuses path-like names', () => {
  assert.throws(() => new RotatingLog({ dir: '.', baseName: '../evil' }));
  assert.throws(() => new RotatingLog({ dir: '.', baseName: 'a/b' }));
});
