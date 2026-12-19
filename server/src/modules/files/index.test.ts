import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { makeTestApp } from '../../shared/testing.ts';
import filesModule, { checkWindowsPath, createFilesModule, isPathInside, validateWindowsPath, type FilesServices } from './index.ts';
import type { PowerShellHost, PowerShellRunner } from './powershell.ts';
import { DriveGate } from './drive-gate.ts';

let root = '';

before(async () => {
  root = validateWindowsPath(await mkdtemp(join(tmpdir(), 'pcr-files-routes-')));
  await mkdir(join(root, 'sub'));
  await writeFile(join(root, 'a.txt'), 'abc');
  await writeFile(join(root, 'hidden.txt'), 'h');
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A PowerShell host that never spawns anything: answers the hidden-attribute probe from a list. */
function fakePowerShell(hiddenNames: string[] = []): PowerShellHost & { scripts: string[]; stopped: boolean } {
  const host = {
    scripts: [] as string[],
    stopped: false,
    running: 0,
    run: (async (script) => {
      host.scripts.push(script);
      if (script.includes('-Attributes Hidden')) return hiddenNames.join('\r\n');
      return '{}';
    }) as PowerShellRunner,
    stop() {
      host.stopped = true;
    },
  };
  return host;
}

async function setup(hiddenNames: string[] = []) {
  const ps = fakePowerShell(hiddenNames);
  let services: FilesServices | undefined;
  const mod = createFilesModule({
    powershell: ps,
    home: root,
    browser: {
      drives: async () => [{ name: 'C:', path: 'C:\\', totalBytes: 100, freeBytes: 40 }],
    },
    onReady: (s) => {
      services = s;
    },
  });
  const t = await makeTestApp(mod);
  return { ...t, ps, services: () => services! };
}

const q = (params: Record<string, string | number | boolean>) =>
  new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();

test('module: default export is the files section and re-exports path helpers', () => {
  assert.equal(filesModule.name, 'files');
  assert.equal(typeof filesModule.register, 'function');
  assert.equal(checkWindowsPath('C:/x').ok, true);
  assert.equal(isPathInside('C:\\a\\b', 'C:\\a'), true);
});

test('GET /api/files/roots → drives + shortcuts', async () => {
  const t = await setup();
  try {
    await mkdir(join(root, 'Desktop'), { recursive: true });
    const res = await t.app.inject({ method: 'GET', url: '/api/files/roots' });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.deepEqual(body.drives, [{ name: 'C:', path: 'C:\\', totalBytes: 100, freeBytes: 40 }]);
    if (process.platform === 'win32') {
      assert.deepEqual(body.shortcuts, [{ id: 'desktop', name: 'Desktop', path: `${root}\\Desktop` }]);
    }
  } finally {
    await rm(join(root, 'Desktop'), { recursive: true, force: true });
    await t.cleanup();
  }
});

test('GET /api/files/list → listing, hidden filtered via the (fake) PowerShell probe', async () => {
  const t = await setup(['hidden.txt']);
  try {
    const res = await t.app.inject({ method: 'GET', url: `/api/files/list?${q({ path: root })}` });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.path, root);
    assert.equal(typeof body.parent, 'string');
    assert.equal(body.nextCursor, null);
    const expected = process.platform === 'win32' ? ['sub', 'a.txt'] : ['sub', 'a.txt', 'hidden.txt'];
    assert.deepEqual(body.items.map((i: { name: string }) => i.name), expected);
    const a = body.items.find((i: { name: string }) => i.name === 'a.txt');
    assert.deepEqual(Object.keys(a).sort(), ['ext', 'hidden', 'modifiedAt', 'name', 'path', 'size', 'type']);
    assert.equal(a.size, 3);

    const all = await t.app.inject({ method: 'GET', url: `/api/files/list?${q({ path: root, showHidden: true })}` });
    assert.equal(all.json().items.length, 3);
  } finally {
    await t.cleanup();
  }
  assert.equal(t.ps.stopped, true, 'stop() stops the PowerShell host');
});

test('GET /api/files/list → paging with limit + cursor', async () => {
  const t = await setup();
  try {
    const first = (await t.app.inject({ method: 'GET', url: `/api/files/list?${q({ path: root, limit: 2, showHidden: true })}` })).json();
    assert.equal(first.items.length, 2);
    assert.equal(typeof first.nextCursor, 'string');
    const second = (
      await t.app.inject({
        method: 'GET',
        url: `/api/files/list?${q({ path: root, limit: 2, showHidden: true, cursor: first.nextCursor })}`,
      })
    ).json();
    assert.equal(second.items.length, 1);
    assert.equal(second.nextCursor, null);
  } finally {
    await t.cleanup();
  }
});

test('GET /api/files/list → validation and error bodies', async () => {
  const t = await setup();
  try {
    const cases: Array<[string, number, string]> = [
      ['/api/files/list', 400, 'invalid_request'],
      [`/api/files/list?${q({ path: root, sort: 'random' })}`, 400, 'invalid_request'],
      [`/api/files/list?${q({ path: root, limit: 0 })}`, 400, 'invalid_request'],
      [`/api/files/list?${q({ path: root, limit: 1001 })}`, 400, 'invalid_request'],
      [`/api/files/list?${q({ path: root, order: 'up' })}`, 400, 'invalid_request'],
      [`/api/files/list?${q({ path: root, cursor: 'garbage' })}`, 400, 'invalid_cursor'],
      [`/api/files/list?${q({ path: '\\\\attacker\\share' })}`, 400, 'invalid_path'],
      [`/api/files/list?${q({ path: '\\\\?\\C:\\Windows' })}`, 400, 'invalid_path'],
      [`/api/files/list?${q({ path: '..\\..\\Windows' })}`, 400, 'invalid_path'],
      [`/api/files/list?${q({ path: `${root}\\missing` })}`, 404, 'not_found'],
      [`/api/files/list?${q({ path: `${root}\\a.txt` })}`, 400, 'not_a_directory'],
      [`/api/files/list?path=C%3A%5C&path=D%3A%5C`, 400, 'invalid_request'],
    ];
    for (const [url, status, code] of cases) {
      const res = await t.app.inject({ method: 'GET', url });
      assert.equal(res.statusCode, status, url);
      const body = res.json();
      assert.equal(body.error.code, code, url);
      assert.equal(typeof body.error.message, 'string');
      assert.doesNotMatch(res.body, /at .*\.ts:\d+/, 'no stack traces');
    }
  } finally {
    await t.cleanup();
  }
});

test('GET /api/files/stat', async () => {
  const t = await setup(['hidden.txt']);
  try {
    const res = await t.app.inject({ method: 'GET', url: `/api/files/stat?${q({ path: `${root}/a.txt` })}` });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.path, `${root}\\a.txt`);
    assert.equal(body.parent, root);
    assert.equal(body.type, 'file');
    assert.equal(body.ext, 'txt');
    assert.equal(body.hidden, false);
    assert.equal(typeof body.createdAt, 'string');

    if (process.platform === 'win32') {
      const h = await t.app.inject({ method: 'GET', url: `/api/files/stat?${q({ path: `${root}\\hidden.txt` })}` });
      assert.equal(h.json().hidden, true);
    }

    const missing = await t.app.inject({ method: 'GET', url: `/api/files/stat?${q({ path: `${root}\\nope` })}` });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, 'not_found');
    const ads = await t.app.inject({ method: 'GET', url: `/api/files/stat?${q({ path: `${root}\\a.txt:hidden` })}` });
    assert.equal(ads.statusCode, 400);
    assert.equal(ads.json().error.code, 'invalid_path');
    const none = await t.app.inject({ method: 'GET', url: '/api/files/stat' });
    assert.equal(none.statusCode, 400);
  } finally {
    await t.cleanup();
  }
});

test('module: the hidden probe only ever receives the path through env, never in the script', async () => {
  const t = await setup();
  try {
    await t.app.inject({ method: 'GET', url: `/api/files/list?${q({ path: root })}` });
    for (const s of t.ps.scripts) assert.ok(!s.includes(root));
    assert.ok(t.services().browser);
  } finally {
    await t.cleanup();
  }
});

test('roots: shortcuts dropped while the drive was not responding come back once it recovers', async () => {
  await mkdir(join(root, 'Desktop'), { recursive: true });
  let now = 0;
  const gate = new DriveGate({ timeoutMs: 20 });
  let services: FilesServices | undefined;
  const mod = createFilesModule({
    powershell: fakePowerShell(),
    home: root,
    browser: { gate, now: () => now, drives: async () => [] },
    onReady: (s) => {
      services = s;
    },
  });
  const t = await makeTestApp(mod);
  let release!: () => void;
  try {
    // Make the temp dir's drive stuck: one call on it hangs past the gate's threshold.
    const hung = gate.run(root, () => new Promise<void>((r) => (release = r)));
    await hung.catch(() => undefined);
    assert.equal(gate.isStuck(root), true);
    assert.deepEqual((await services!.browser.roots()).shortcuts, []);

    release();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(gate.isStuck(root), false);
    now = 10_000; // the short retry period, not the 5-minute shortcut cache
    assert.deepEqual((await services!.browser.roots()).shortcuts, [{ id: 'desktop', name: 'Desktop', path: `${root}\\Desktop` }]);
  } finally {
    release?.();
    await rm(join(root, 'Desktop'), { recursive: true, force: true });
    await t.cleanup();
  }
});
