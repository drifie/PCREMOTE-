import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import Fastify from 'fastify';
import { defaultConfig } from '../../shared/config.ts';
import { makeTestApp } from '../../shared/testing.ts';
import type { PowerShellRunner } from '../files/powershell.ts';
import { isDefaultMediaFolders, resolveMediaFolders } from './folders.ts';
import { createMediaModule, type MediaServices } from './index.ts';
import { fakeRunner, probeJson, tempMedia, writeThumb } from './test-helpers.ts';

const log = Fastify({ logger: false }).log;
const DATA = 'C:\\data';
const [PICTURES, VIDEOS] = defaultConfig(DATA).mediaFolders as [string, string];

describe('isDefaultMediaFolders', () => {
  it('is true only for the default ~\\Pictures + ~\\Videos list', () => {
    assert.ok(isDefaultMediaFolders([PICTURES, VIDEOS], DATA));
    assert.ok(isDefaultMediaFolders([PICTURES.toUpperCase(), `${VIDEOS}\\`], DATA));
    assert.ok(!isDefaultMediaFolders([PICTURES], DATA));
    assert.ok(!isDefaultMediaFolders([VIDEOS, PICTURES], DATA));
    assert.ok(!isDefaultMediaFolders(['D:\\Photos', VIDEOS], DATA));
    assert.ok(!isDefaultMediaFolders(undefined, DATA));
  });
});

describe('resolveMediaFolders', () => {
  const oneDrive = join(homedir(), 'OneDrive');
  it('default config → the redirected (OneDrive) Pictures and Videos', async () => {
    const roots = await resolveMediaFolders({
      configured: [PICTURES, VIDEOS],
      dataDir: DATA,
      log,
      knownFolders: async () => ({
        complete: true,
        folders: [
          { id: 'desktop', name: 'Desktop', path: join(oneDrive, 'Desktop') },
          { id: 'pictures', name: 'Pictures', path: join(oneDrive, 'Pictures') },
          { id: 'videos', name: 'Videos', path: join(oneDrive, 'Videos') },
        ],
      }),
    });
    assert.deepEqual(roots, [join(oneDrive, 'Pictures'), join(oneDrive, 'Videos')]);
  });
  it('a folder the lookup could not find keeps its default; a failed lookup keeps both', async () => {
    const partial = await resolveMediaFolders({
      configured: [PICTURES, VIDEOS],
      dataDir: DATA,
      log,
      knownFolders: async () => ({ complete: false, folders: [{ id: 'pictures', name: 'Pictures', path: 'E:\\Pics' }] }),
    });
    assert.deepEqual(partial, ['E:\\Pics', VIDEOS]);
    const failed = await resolveMediaFolders({
      configured: [PICTURES, VIDEOS],
      dataDir: DATA,
      log,
      knownFolders: async () => {
        throw new Error('powershell missing');
      },
    });
    assert.deepEqual(failed, [PICTURES, VIDEOS]);
  });
  it('folders set in config.json are used as they are (no lookup)', async () => {
    let called = false;
    const roots = await resolveMediaFolders({
      configured: ['D:\\Photos'],
      dataDir: DATA,
      log,
      knownFolders: async () => {
        called = true;
        return { complete: true, folders: [] };
      },
    });
    assert.deepEqual(roots, ['D:\\Photos']);
    assert.equal(called, false);
  });
});

describe('media module with the default mediaFolders', () => {
  let cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const c of cleanup.reverse()) await c();
    cleanup = [];
  });

  it("scans the user's real (OneDrive) Pictures / Videos found through the Known Folders lookup", async () => {
    // A fake "OneDrive" with Pictures and Videos in a temp folder; the fake PowerShell answers like the
    // registry of a machine whose folders are redirected into OneDrive. No real PowerShell runs.
    const od = await tempMedia();
    cleanup.push(() => od.cleanup());
    await od.file('Pictures\\Camera Roll\\IMG_0001.jpg', 'jpeg');
    await od.file('Videos\\clip.mp4', 'mp4');
    const scripts: string[] = [];
    const powershell: PowerShellRunner = async (script) => {
      scripts.push(script);
      return JSON.stringify({ 'My Pictures': join(od.dir, 'Pictures'), 'My Video': join(od.dir, 'Videos') });
    };
    const runner = fakeRunner(async ({ command, args }) => {
      if (command === 'ffprobe') return { stdout: probeJson({ width: 10, height: 10 }) };
      await writeThumb(args);
      return {};
    });
    let services: MediaServices | undefined;
    const t = await makeTestApp(createMediaModule({ runner, powershell, autoRefresh: false, onReady: (s) => (services = s) }));
    cleanup.push(() => t.cleanup());
    assert.deepEqual(t.ctx.config.mediaFolders, defaultConfig(t.dataDir).mediaFolders, 'the test really uses the defaults');
    assert.equal(scripts.length, 1);
    assert.match(scripts[0]!, /User Shell Folders/);
    assert.deepEqual(services!.library.roots, [join(od.dir, 'Pictures'), join(od.dir, 'Videos')]);

    const r = await t.app.inject({ method: 'POST', url: '/api/media/refresh?wait=true' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().count, 2);
    assert.deepEqual(r.json().unavailableRoots, []);
    const status = (await t.app.inject({ method: 'GET', url: '/api/media/status' })).json();
    assert.deepEqual(status.roots, [
      { path: join(od.dir, 'Pictures'), available: true },
      { path: join(od.dir, 'Videos'), available: true },
    ]);
  });

  it('explicit mediaFolders never start the lookup', async () => {
    const m = await tempMedia();
    cleanup.push(() => m.cleanup());
    let calls = 0;
    const t = await makeTestApp(
      createMediaModule({
        runner: fakeRunner(),
        autoRefresh: false,
        powershell: async () => {
          calls++;
          return '{}';
        },
      }),
      { mediaFolders: [m.dir] },
    );
    cleanup.push(() => t.cleanup());
    assert.equal(calls, 0);
  });
});
