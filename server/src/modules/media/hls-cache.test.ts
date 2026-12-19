import assert from 'node:assert/strict';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { HlsCache, hlsKey, keyOfRecord } from './hls-cache.ts';
import { FAKE_TS, writeSegments } from './hls-test-helpers.ts';
import { mediaId } from './media-id.ts';
import { tempMedia } from './test-helpers.ts';
import { fileVersion } from './thumbnails.ts';

const ID_A = mediaId('C:\\V\\a.mkv');
const ID_B = mediaId('C:\\V\\b.mkv');
const ID_C = mediaId('C:\\V\\c.mkv');
const REC = { size: 100, mtimeMs: 1000 };
const V = fileVersion(REC);
const DAY = 24 * 3600_000;

describe('HlsCache', () => {
  let tmp: Awaited<ReturnType<typeof tempMedia>>;
  let cache: HlsCache;

  beforeEach(async () => {
    tmp = await tempMedia();
    cache = new HlsCache(join(tmp.dir, 'media-hls'));
  });
  afterEach(() => tmp.cleanup());

  const fill = async (key: string, segments: number, mtime: Date) => {
    const dir = await cache.prepare(key);
    await writeSegments(dir, 0, segments);
    for (const name of await readdir(dir)) await utimes(join(dir, name), mtime, mtime);
    return dir;
  };

  it('keys are "<id>-<version>"; anything else (traversal) is refused', () => {
    assert.equal(hlsKey(ID_A, V), `${ID_A}-${V}`);
    assert.equal(keyOfRecord({ id: ID_A, ...REC }), `${ID_A}-${V}`);
    assert.equal(cache.dirFor(hlsKey(ID_A, V)), join(tmp.dir, 'media-hls', `${ID_A}-${V}`));
    for (const bad of ['..', `..\\${ID_A}-${V}`, `${ID_A}-${V}\\..`, 'C:\\Windows', `${ID_A.toUpperCase()}-${V}`, '']) {
      assert.throws(() => cache.dirFor(bad), RangeError, bad);
    }
  });

  it('hasSegment is true only for complete, non-empty segment files', async () => {
    const key = hlsKey(ID_A, V);
    assert.equal(await cache.hasSegment(key, 0), false);
    const dir = await cache.prepare(key);
    await writeFile(join(dir, 'seg-00000.ts.tmp'), FAKE_TS); // still being written
    await writeFile(join(dir, 'seg-00001.ts'), '');
    await writeSegments(dir, 2, 3);
    assert.equal(await cache.hasSegment(key, 0), false);
    assert.equal(await cache.hasSegment(key, 1), false);
    assert.equal(await cache.hasSegment(key, 2), true);
    assert.equal(cache.segmentFile(key, 2), join(dir, 'seg-00002.ts'));
  });

  it('writes and reads the plan that made the segments', async () => {
    const key = hlsKey(ID_A, V);
    assert.equal(await cache.readMeta(key), null);
    await cache.prepare(key);
    await cache.writeMeta(key, { decoder: 'cuda', gpuFrames: true, encoder: 'nvenc' }, Date.UTC(2026, 0, 1));
    assert.deepEqual(await cache.readMeta(key), {
      decoder: 'cuda',
      gpuFrames: true,
      encoder: 'nvenc',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await writeFile(join(cache.dirFor(key), 'meta.json'), '{"decoder":"x","encoder":"nvenc"}');
    assert.equal(await cache.readMeta(key), null);
  });

  it('prune removes removed / changed videos, old folders and stray temp files; keeps active ones', async () => {
    const now = Date.now();
    const fresh = new Date(now - 1000);
    const old = new Date(now - 30 * DAY);
    const kept = await fill(hlsKey(ID_A, V), 2, fresh);
    await writeFile(join(kept, 'seg-00002.ts.tmp'), 'half'); // left by a killed run
    await fill(hlsKey(ID_B, V), 2, fresh); // B was deleted from the gallery
    await fill(hlsKey(ID_A, 'aaaaaaaaaa'), 2, fresh); // old version of A
    await fill(hlsKey(ID_C, V), 2, old); // unused for a month
    const activeDir = await fill(hlsKey(ID_C, 'bbbbbbbbbb'), 1, old); // being converted right now
    await writeFile(join(activeDir, 'seg-00001.ts.tmp'), 'writing');
    await mkdir(join(cache.root, 'not-a-cache-folder'));

    const current = new Map([
      [ID_A, REC],
      [ID_C, REC],
    ]);
    const r = await cache.prune({
      current,
      active: new Set([hlsKey(ID_C, 'bbbbbbbbbb')]),
      maxBytes: 1024 ** 3,
      maxAgeMs: 7 * DAY,
      now,
    });
    assert.equal(r.removedDirs, 3);
    assert.deepEqual([...r.removedKeys].sort(), [hlsKey(ID_B, V), hlsKey(ID_A, 'aaaaaaaaaa'), hlsKey(ID_C, V)].sort());
    assert.deepEqual((await readdir(cache.root)).sort(), [hlsKey(ID_A, V), hlsKey(ID_C, 'bbbbbbbbbb'), 'not-a-cache-folder'].sort());
    assert.deepEqual((await readdir(kept)).sort(), ['seg-00000.ts', 'seg-00001.ts']);
    assert.ok((await readdir(activeDir)).includes('seg-00001.ts.tmp'));
  });

  it('prune without the index only trims by age and size, oldest-used first', async () => {
    const now = Date.now();
    const a = hlsKey(ID_A, V);
    const b = hlsKey(ID_B, V);
    const c = hlsKey(ID_C, V);
    await fill(a, 2, new Date(now - 3000));
    await fill(b, 2, new Date(now - 2000));
    await fill(c, 2, new Date(now - 1000));
    cache.touch(a, now); // A was just played from the cache
    const r = await cache.prune({ current: null, active: new Set(), maxBytes: FAKE_TS.length * 4, maxAgeMs: DAY, now });
    assert.equal(r.removedDirs, 1);
    assert.equal(r.totalBytes, FAKE_TS.length * 4);
    assert.deepEqual((await readdir(cache.root)).sort(), [a, c].sort());
  });

  it('prune on a missing cache folder is a no-op', async () => {
    assert.deepEqual(await cache.prune({ current: new Map(), active: new Set(), maxBytes: 0, maxAgeMs: 0, now: Date.now() }), {
      removedDirs: 0,
      removedKeys: [],
      freedBytes: 0,
      totalBytes: 0,
    });
  });
});
