import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ApiError } from '../errors.ts';
import { cwdStatState, MAX_STUCK_STATS, resolveSessionCwd } from './session-cwd.ts';

let dir: string;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pcr-cwd-'));
  await writeFile(join(dir, 'file.txt'), 'x');
});
after(() => rm(dir, { recursive: true, force: true }));

async function code(value: unknown, statFn?: typeof stat, timeoutMs?: number): Promise<string> {
  try {
    await resolveSessionCwd(value, statFn, timeoutMs);
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.equal(err.statusCode, 400);
    return err.code;
  }
  return 'ok';
}

/** A stat() that never answers until release(); then every pending call reports a folder. */
function hanging() {
  const pending: ((v: unknown) => void)[] = [];
  const h = {
    calls: 0,
    statFn: (() => {
      h.calls++;
      return new Promise((r) => pending.push(r));
    }) as unknown as typeof stat,
    release: () => {
      for (const r of pending.splice(0)) r({ isDirectory: () => true });
    },
  };
  return h;
}

const settled = () => new Promise<void>((r) => setImmediate(r));

describe('resolveSessionCwd', () => {
  it('accepts an existing folder and normalizes it', async () => {
    const got = await resolveSessionCwd(`${dir.replace(/\\/g, '/')}/`);
    assert.equal(got.toLowerCase(), dir.toLowerCase());
    assert.match(got, /^[A-Z]:\\/);
  });

  it('rejects missing folders and files', async () => {
    assert.equal(await code(join(dir, 'nope')), 'cwd_not_found');
    assert.equal(await code(join(dir, 'file.txt', 'sub')), 'cwd_not_found');
    assert.equal(await code(join(dir, 'file.txt')), 'cwd_not_directory');
  });

  it('rejects empty, relative, UNC and device paths before touching the disk', async () => {
    let touched = false;
    const spy = (async () => {
      touched = true;
      throw new Error('should not be called');
    }) as unknown as typeof stat;
    for (const v of ['', '   ', null, 42, 'relative\\dir', '..\\..', '\\\\server\\share', '\\\\?\\C:\\x', '\\\\.\\PhysicalDrive0', 'C:', 'C:\\a\u0000b', 'C:\\a<b']) {
      assert.equal(await code(v, spy), 'invalid_cwd', JSON.stringify(v));
    }
    assert.equal(touched, false);
  });

  it('maps access errors to cwd_not_accessible', async () => {
    const denied = (async () => {
      throw Object.assign(new Error('denied'), { code: 'EPERM' });
    }) as unknown as typeof stat;
    assert.equal(await code('C:\\Windows\\System32\\config', denied), 'cwd_not_accessible');
  });

  it('times out a folder that never answers (offline network drive) as cwd_not_accessible', async () => {
    const h = hanging();
    const t0 = Date.now();
    assert.equal(await code('Z:\\share\\proj', h.statFn, 30), 'cwd_not_accessible');
    assert.ok(Date.now() - t0 < 2000);
    h.release();
    await settled();
  });

  it('never starts a second stat while one is still stuck: same folder shares it, same drive fails fast', async () => {
    const h = hanging();
    const [a, b] = await Promise.all([code('Y:\\proj', h.statFn, 30), code('y:\\PROJ\\', h.statFn, 30)]);
    assert.deepEqual([a, b], ['cwd_not_accessible', 'cwd_not_accessible']);
    assert.equal(h.calls, 1, 'one stat for both requests');
    assert.deepEqual(cwdStatState(), { inflight: 1, stuck: 1 });

    // Retries on the stuck drive answer at once, without blocking another threadpool thread.
    const t0 = Date.now();
    assert.equal(await code('Y:\\proj', h.statFn, 10_000), 'cwd_not_accessible');
    assert.equal(await code('Y:\\other', h.statFn, 10_000), 'cwd_not_accessible');
    assert.ok(Date.now() - t0 < 1000);
    assert.equal(h.calls, 1);

    // Once Windows gives up on the stuck stat, the drive can be checked again.
    h.release();
    await settled();
    assert.deepEqual(cwdStatState(), { inflight: 0, stuck: 0 });
    let fresh = 0;
    const answers = (async () => {
      fresh++;
      return { isDirectory: () => true };
    }) as unknown as typeof stat;
    assert.equal(await code('Y:\\proj', answers, 1000), 'ok');
    assert.equal(fresh, 1);
    assert.deepEqual(cwdStatState(), { inflight: 0, stuck: 0 });
  });

  it(`at most ${MAX_STUCK_STATS} stuck stats in total, whatever the drive`, async () => {
    const h = hanging();
    const drives = ['P', 'Q', 'R', 'S'].slice(0, MAX_STUCK_STATS);
    for (const d of drives) assert.equal(await code(`${d}:\\x`, h.statFn, 20), 'cwd_not_accessible');
    assert.equal(h.calls, MAX_STUCK_STATS);
    assert.equal(await code('T:\\x', h.statFn, 10_000), 'cwd_not_accessible');
    assert.equal(h.calls, MAX_STUCK_STATS, 'no stat started on a fresh drive while the pool is at risk');
    h.release();
    await settled();
    assert.deepEqual(cwdStatState(), { inflight: 0, stuck: 0 });
  });
});
