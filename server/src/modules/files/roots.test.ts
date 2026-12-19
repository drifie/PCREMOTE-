import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DriveGate } from './drive-gate.ts';
import { probeDrives, type StatfsFn } from './drives.ts';
import { KNOWN_FOLDERS_SCRIPT, parseKnownFoldersOutput, resolveKnownFolders } from './known-folders.ts';

test('drives: only drives that answer, in letter order, with sizes', async () => {
  const statfs: StatfsFn = async (p) => {
    if (p === 'C:\\') return { bsize: 4096, blocks: 1000, bavail: 250 };
    if (p === 'D:\\') return { bsize: 512, blocks: 10, bavail: 0 };
    const err = Object.assign(new Error('nope'), { code: 'ENOENT' });
    throw err;
  };
  const drives = await probeDrives({ statfs, letters: 'DCAE' });
  assert.deepEqual(drives, [
    { name: 'D:', path: 'D:\\', totalBytes: 5120, freeBytes: 0 },
    { name: 'C:', path: 'C:\\', totalBytes: 4096000, freeBytes: 1024000 },
  ]);
});

test('drives: a drive that hangs is left out after the timeout', async () => {
  const statfs: StatfsFn = (p) =>
    p === 'Z:\\' ? new Promise(() => {}) : Promise.resolve({ bsize: 1, blocks: 1, bavail: 1 });
  const started = Date.now();
  const drives = await probeDrives({ statfs, letters: 'CZ', timeoutMs: 50 });
  assert.deepEqual(drives.map((d) => d.name), ['C:']);
  assert.ok(Date.now() - started < 2000);
});

test('drives: a letter whose statfs still hangs is not probed again (no pile-up on the threadpool)', async () => {
  const gate = new DriveGate();
  const calls: Record<string, number> = {};
  let releaseZ!: () => void;
  const statfs: StatfsFn = (p) => {
    calls[p] = (calls[p] ?? 0) + 1;
    if (p === 'Z:\\' && calls[p] === 1) {
      return new Promise((resolve) => {
        releaseZ = () => resolve({ bsize: 1, blocks: 2, bavail: 1 });
      });
    }
    return Promise.resolve({ bsize: 1, blocks: 1, bavail: 1 });
  };
  for (let i = 0; i < 5; i++) {
    const drives = await probeDrives({ statfs, letters: 'CZ', timeoutMs: 20, gate });
    assert.deepEqual(drives.map((d) => d.name), ['C:']);
  }
  assert.equal(calls['Z:\\'], 1); // one hung call, not five
  assert.equal(calls['C:\\'], 5);
  releaseZ();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const drives = await probeDrives({ statfs, letters: 'CZ', timeoutMs: 20, gate });
  assert.deepEqual(drives.map((d) => d.name), ['C:', 'Z:']);
  assert.equal(calls['Z:\\'], 2);
});

test('drives: a slow (not dead) drive only stops the probe waiting — it is not marked stuck, lists on it still work', async () => {
  // Scaled down: statfs takes 80 ms, the probe waits 20 ms, the gate's stuck threshold is 10 s.
  const gate = new DriveGate({ maxPerDrive: 1 });
  let finishStatfs!: () => void;
  const statfs: StatfsFn = (p) =>
    p === 'D:\\'
      ? new Promise((resolve) => {
          finishStatfs = () => resolve({ bsize: 1, blocks: 8, bavail: 4 });
        })
      : Promise.resolve({ bsize: 1, blocks: 1, bavail: 1 });
  const lastKnown = new Map([['D', { name: 'D:', path: 'D:\\', totalBytes: 8, freeBytes: 4 }]]);
  // A list on D: queued behind the slow statfs (maxPerDrive 1).
  const probe = probeDrives({ statfs, letters: 'CD', timeoutMs: 20, gate, lastKnown });
  const list = gate.run('D:\\folder', async () => 'listed');
  const drives = await probe;
  // Slow, not stuck: shown with its last known sizes.
  assert.deepEqual(drives.map((d) => d.name), ['C:', 'D:']);
  assert.equal(gate.isStuck('D:\\'), false);
  // New calls on D: are not refused, and the queued one is not failed.
  const later = gate.run('D:\\other', async () => 'stat');
  finishStatfs();
  assert.equal(await list, 'listed');
  assert.equal(await later, 'stat');
});

test('drives: a stuck drive or a real error drops the letter (and its last known answer)', async () => {
  const gate = new DriveGate({ timeoutMs: 20 });
  const lastKnown = new Map([
    ['Y', { name: 'Y:', path: 'Y:\\', totalBytes: 1, freeBytes: 1 }],
    ['Z', { name: 'Z:', path: 'Z:\\', totalBytes: 1, freeBytes: 1 }],
  ]);
  const statfs: StatfsFn = (p) =>
    p === 'Z:\\' ? new Promise(() => {}) : Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' }));
  await probeDrives({ statfs, letters: 'YZ', timeoutMs: 5, gate, lastKnown });
  await new Promise((r) => setTimeout(r, 60)); // Z:'s statfs passes the stuck threshold
  assert.equal(gate.isStuck('Z:\\'), true);
  assert.deepEqual(await probeDrives({ statfs, letters: 'YZ', timeoutMs: 5, gate, lastKnown }), []);
  assert.equal(lastKnown.has('Y'), false);
});

test('drives: weird sizes become null', async () => {
  const drives = await probeDrives({ statfs: async () => ({ bsize: Number.NaN, blocks: 1, bavail: 1 }), letters: 'C' });
  assert.deepEqual(drives, [{ name: 'C:', path: 'C:\\', totalBytes: null, freeBytes: null }]);
});

test('known folders: script is a read-only constant without double quotes', () => {
  assert.ok(!KNOWN_FOLDERS_SCRIPT.includes('"'));
  assert.match(KNOWN_FOLDERS_SCRIPT, /Get-ItemProperty/);
  assert.doesNotMatch(KNOWN_FOLDERS_SCRIPT, /Set-|New-Item|Remove-|reg add/i);
});

test('known folders: parse output', () => {
  assert.deepEqual(parseKnownFoldersOutput('\uFEFF{"Desktop":"C:\\\\x","Bad":5}\r\n'), { Desktop: 'C:\\x' });
  assert.deepEqual(parseKnownFoldersOutput(''), {});
  assert.deepEqual(parseKnownFoldersOutput('[1]'), {});
  assert.deepEqual(parseKnownFoldersOutput('garbage'), {});
});

test('known folders: registry (OneDrive) locations win, home fallback, only existing folders', async () => {
  const existing = new Set([
    'C:\\Users\\me\\OneDrive\\Desktop',
    'C:\\Users\\me\\Documents',
    'C:\\Users\\me\\Downloads',
    'C:\\Users\\me\\OneDrive\\Pictures',
  ]);
  const run = async () =>
    JSON.stringify({
      Desktop: 'C:\\Users\\me\\OneDrive\\Desktop',
      Personal: 'C:\\Users\\me\\OneDrive\\Documents', // registry says OneDrive but it doesn't exist → fallback
      'My Pictures': 'C:/Users/me/OneDrive/Pictures/',
      'My Video': '\\\\server\\share\\Videos', // UNC → ignored; home fallback doesn't exist either
    });
  const { folders, complete } = await resolveKnownFolders({ run, home: 'C:\\Users\\me', isDirectory: async (p) => existing.has(p) });
  assert.equal(complete, true);
  assert.deepEqual(folders, [
    { id: 'desktop', name: 'Desktop', path: 'C:\\Users\\me\\OneDrive\\Desktop' },
    { id: 'documents', name: 'Documents', path: 'C:\\Users\\me\\Documents' },
    { id: 'downloads', name: 'Downloads', path: 'C:\\Users\\me\\Downloads' },
    { id: 'pictures', name: 'Pictures', path: 'C:\\Users\\me\\OneDrive\\Pictures' },
  ]);
});

test('known folders: PowerShell failure falls back to the home folder', async () => {
  const warnings: unknown[] = [];
  const { folders } = await resolveKnownFolders({
    run: async () => {
      throw new Error('boom');
    },
    home: 'C:\\Users\\me',
    isDirectory: async () => true,
    log: { warn: (...a: unknown[]) => warnings.push(a) } as never,
  });
  assert.deepEqual(folders.map((f) => f.path), [
    'C:\\Users\\me\\Desktop',
    'C:\\Users\\me\\Documents',
    'C:\\Users\\me\\Downloads',
    'C:\\Users\\me\\Pictures',
    'C:\\Users\\me\\Videos',
  ]);
  assert.equal(warnings.length, 1);
});

test('known folders: without a runner only the home folder is used', async () => {
  const { folders } = await resolveKnownFolders({ home: 'C:\\Users\\me', isDirectory: async (p) => p.endsWith('Videos') });
  assert.deepEqual(folders, [{ id: 'videos', name: 'Videos', path: 'C:\\Users\\me\\Videos' }]);
});

test('known folders: a folder that can\'t be checked right now is left out (no fallback) and the result is incomplete', async () => {
  const run = async () => JSON.stringify({ Personal: 'Z:\\Docs' }); // Documents redirected to a dead drive
  const res = await resolveKnownFolders({
    run,
    home: 'C:\\Users\\me',
    isDirectory: async (p) => {
      if (p.startsWith('Z:')) throw new Error('drive_not_responding');
      return true;
    },
  });
  assert.equal(res.complete, false);
  // Documents is not replaced by C:\Users\me\Documents (that would be the wrong folder).
  assert.deepEqual(res.folders.map((f) => f.id), ['desktop', 'downloads', 'pictures', 'videos']);
});
