import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QuickAction } from '../../shared/config.ts';
import { makeTestApp } from '../../shared/testing.ts';
import type { ClipboardBackend } from './clipboard/clipboard-backend.ts';
import { ClipboardError } from './clipboard/clipboard-backend.ts';
import { createPcModule, type PcModuleDeps } from './index.ts';
import { ScreenUnavailableError, type ScreenCapturer } from './screen/screen-capturer.ts';
import type { StatusProbes } from './status/status-service.ts';
import { FakeChild, FakeRunner, fakeSpawn, result } from './test-helpers.ts';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]);

const probes: StatusProbes = {
  host: () => ({ hostname: 'LOQ', os: 'Windows 11 Home (10.0.26300)', uptimeSec: 3600 }),
  cpu: () => ({ model: 'i5-13450HX', cores: 16, usagePercent: 7.5 }),
  memory: () => ({ totalBytes: 16e9, usedBytes: 8e9 }),
  disks: async () => [{ mount: 'C:\\', totalBytes: 500e9, freeBytes: 100e9 }],
  gpu: async () => null,
  battery: async () => ({ percent: 97, charging: true, pluggedIn: true }),
};

const QUICK_ACTIONS: QuickAction[] = [
  { id: 'build', name: 'Build', command: 'C:\\tools\\build.exe', args: ['--release'], cwd: 'C:\\src', confirm: true },
  { id: 'dev', name: 'Dev server', command: 'C:\\tools\\dev.exe', args: [], background: true },
];

/** Every side effect faked: no real processes, captures, clipboard or lock. */
async function setup(over: Partial<PcModuleDeps> = {}, quickActions: QuickAction[] = QUICK_ACTIONS) {
  const runner = new FakeRunner(() => result({ stdout: 'built', stderr: 'warn', durationMs: 42 }));
  const bg = fakeSpawn((c) => setImmediate(() => c.child.emit('spawn')));
  const killed: FakeChild[] = [];
  let clip = 'initial';
  const clipboard: ClipboardBackend = {
    readText: async () => ({ text: clip, truncated: false }),
    writeText: async (t) => {
      clip = t;
    },
  };
  const screen: ScreenCapturer = { capture: async ({ maxWidth }) => ({ jpeg: JPEG, screenWidth: 4480, screenHeight: 1440, width: maxWidth, height: 514 }) };
  const t = await makeTestApp(
    createPcModule({
      runner,
      spawn: bg.spawn,
      killTree: (c) => killed.push(c as unknown as FakeChild),
      statusProbes: probes,
      screen,
      clipboard,
      ...over,
    }),
    { quickActions },
  );
  return { ...t, runner, bg, killed, getClip: () => clip };
}

test('GET /api/pc/status returns the snapshot', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/pc/status' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    const body = res.json();
    assert.equal(body.hostname, 'LOQ');
    assert.deepEqual(body.cpu, { model: 'i5-13450HX', cores: 16, usagePercent: 7.5 });
    assert.equal(body.gpu, null);
    assert.equal(body.battery.percent, 97);
    assert.equal(typeof body.at, 'string');
    assert.equal(t.runner.calls.length, 0); // all probes injected
  } finally {
    await t.cleanup();
  }
});

test('GET /api/pc/screen returns a JPEG with size headers and default params', async () => {
  const seen: unknown[] = [];
  const t = await setup({
    screen: { capture: async (o) => (seen.push(o), { jpeg: JPEG, screenWidth: 4480, screenHeight: 1440, width: o.maxWidth, height: 514 }) },
  });
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/pc/screen' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/jpeg');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-screen-width'], '4480');
    assert.equal(res.headers['x-image-width'], '1600');
    assert.deepEqual(res.rawPayload, JPEG);
    assert.deepEqual(seen[0], { maxWidth: 1600, quality: 70 });
    const custom = await t.app.inject({ method: 'GET', url: '/api/pc/screen?maxWidth=800&quality=40' });
    assert.equal(custom.statusCode, 200);
    assert.deepEqual(seen[1], { maxWidth: 800, quality: 40 });
  } finally {
    await t.cleanup();
  }
});

test('GET /api/pc/screen validates params', async () => {
  const t = await setup();
  try {
    for (const q of ['maxWidth=10', 'maxWidth=99999', 'quality=0', 'quality=101', 'maxWidth=abc']) {
      const res = await t.app.inject({ method: 'GET', url: `/api/pc/screen?${q}` });
      assert.equal(res.statusCode, 400, q);
      assert.equal(res.json().error.code, 'invalid_request');
    }
  } finally {
    await t.cleanup();
  }
});

test('GET /api/pc/screen on a locked PC → 409 screen_unavailable', async () => {
  const t = await setup({ screen: { capture: async () => Promise.reject(new ScreenUnavailableError('Winlogon')) } });
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/pc/screen' });
    assert.equal(res.statusCode, 409);
    assert.deepEqual(res.json(), { error: { code: 'screen_unavailable', message: 'The screen is locked or asleep' } });
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pc/input sends a validated event to the (fake) sender; junk → 400', async () => {
  const sent: unknown[] = [];
  const t = await setup({
    inputSender: {
      send: async (event) => {
        sent.push(event);
      },
    },
  });
  try {
    const ok = await t.app.inject({ method: 'POST', url: '/api/pc/input', payload: { type: 'click', x: 0.25, y: 0.5, double: true } });
    assert.equal(ok.statusCode, 204);
    assert.deepEqual(sent, [{ type: 'click', x: 0.25, y: 0.5, button: 'left', double: true }]);
    const typed = await t.app.inject({ method: 'POST', url: '/api/pc/input', payload: { type: 'type', text: 'hello' } });
    assert.equal(typed.statusCode, 204);
    assert.deepEqual(sent[1], { type: 'type', text: 'hello' });
    for (const payload of [{ type: 'click', x: 2, y: 0.5 }, { type: 'hack' }, { nope: true }]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/pc/input', payload });
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
      assert.equal(res.json().error.code, 'invalid_request');
    }
    assert.equal(sent.length, 2);
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pc/input on a locked PC → 409 screen_unavailable', async () => {
  const t = await setup({
    inputSender: {
      send: async () => {
        throw new ScreenUnavailableError('Winlogon');
      },
    },
  });
  try {
    const res = await t.app.inject({ method: 'POST', url: '/api/pc/input', payload: { type: 'move', x: 0.5, y: 0.5 } });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error.code, 'screen_unavailable');
  } finally {
    await t.cleanup();
  }
});

test('GET /api/pc/screen unexpected failure → 500 without internals', async () => {
  const t = await setup({ screen: { capture: async () => Promise.reject(new Error('C:\\Users\\secret stack')) } });
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/pc/screen' });
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error.code, 'screen_capture_failed');
    assert.doesNotMatch(res.body, /secret|stack|at /);
  } finally {
    await t.cleanup();
  }
});

test('GET /api/pc/actions lists names only (no commands, args or cwd)', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/pc/actions' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), {
      items: [
        { id: 'build', name: 'Build', confirm: true, background: false, builtIn: false, requiresPassword: false },
        { id: 'dev', name: 'Dev server', confirm: false, background: true, builtIn: false, requiresPassword: false },
        { id: 'lock', name: 'Lock PC', confirm: true, background: false, builtIn: true, requiresPassword: false },
        { id: 'restart', name: 'Restart PC', confirm: true, background: false, builtIn: true, requiresPassword: true },
        { id: 'shutdown', name: 'Shutdown PC', confirm: true, background: false, builtIn: true, requiresPassword: true },
      ],
      nextCursor: null,
    });
    assert.doesNotMatch(res.body, /build\.exe|release|C:\\\\src|rundll32|shutdown\.exe|0561/);
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pc/actions/:id/run (foreground) returns output and publishes pc.action.finished', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'POST', url: '/api/pc/actions/build/run' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { actionId: 'build', exitCode: 0, stdout: 'built', stderr: 'warn', durationMs: 42, timedOut: false, truncated: false });
    assert.equal(t.runner.calls[0]!.command, 'C:\\tools\\build.exe');
    assert.deepEqual(t.runner.calls[0]!.args, ['--release']);
    assert.equal(t.runner.calls[0]!.timeoutMs, 60_000);
    assert.ok(t.events.some((e) => e.topic === 'pc.action.finished'));
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pc/actions/lock/run uses the mocked runner (never locks for real)', async () => {
  const t = await setup();
  try {
    const res = await t.app.inject({ method: 'POST', url: '/api/pc/actions/lock/run', payload: {} });
    assert.equal(res.statusCode, 200);
    assert.match(t.runner.calls[0]!.command, /rundll32\.exe$/i);
    assert.deepEqual(t.runner.calls[0]!.args, ['user32.dll,LockWorkStation']);
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pc/actions/restart|shutdown/run require password 0561 (mocked runner, never really restarts)', async () => {
  const t = await setup();
  try {
    const noPw = await t.app.inject({ method: 'POST', url: '/api/pc/actions/restart/run' });
    assert.equal(noPw.statusCode, 403);
    assert.equal(noPw.json().error.code, 'bad_password');
    const bad = await t.app.inject({ method: 'POST', url: '/api/pc/actions/shutdown/run', payload: { password: '0000' } });
    assert.equal(bad.statusCode, 403);
    assert.equal(t.runner.calls.length, 0);
    const r1 = await t.app.inject({ method: 'POST', url: '/api/pc/actions/restart/run', payload: { password: '0561' } });
    assert.equal(r1.statusCode, 200);
    assert.match(t.runner.calls[0]!.command, /shutdown\.exe$/i);
    assert.deepEqual(t.runner.calls[0]!.args, ['/r', '/t', '0']);
    const r2 = await t.app.inject({ method: 'POST', url: '/api/pc/actions/shutdown/run', payload: { password: '0561' } });
    assert.equal(r2.statusCode, 200);
    assert.deepEqual(t.runner.calls[1]!.args, ['/s', '/t', '0']);
  } finally {
    await t.cleanup();
  }
});

test('POST /api/pc/actions/:id/run (background) → started + pid; stop() kills it', async () => {
  const t = await setup();
  let cleaned = false;
  try {
    const res = await t.app.inject({ method: 'POST', url: '/api/pc/actions/dev/run' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { actionId: 'dev', started: true, pid: 1000 });
    const again = await t.app.inject({ method: 'POST', url: '/api/pc/actions/dev/run' });
    assert.equal(again.statusCode, 409);
    assert.equal(again.json().error.code, 'action_running');
    await t.cleanup();
    cleaned = true;
    assert.equal(t.killed.length, 1);
    assert.equal(t.killed[0], t.bg.calls[0]!.child);
  } finally {
    if (!cleaned) await t.cleanup();
  }
});

test('POST /api/pc/actions/:id/run: unknown → 404, bad id → 400; the phone cannot create actions', async () => {
  const t = await setup();
  try {
    const unknown = await t.app.inject({ method: 'POST', url: '/api/pc/actions/nope/run' });
    assert.equal(unknown.statusCode, 404);
    assert.equal(unknown.json().error.code, 'not_found');
    const bad = await t.app.inject({ method: 'POST', url: `/api/pc/actions/${encodeURIComponent('..\\x')}/run` });
    assert.equal(bad.statusCode, 400);
    const create = await t.app.inject({ method: 'POST', url: '/api/pc/actions', payload: { id: 'x', command: 'calc.exe' } });
    assert.equal(create.statusCode, 404);
    // A body can't smuggle a command in either.
    const smuggle = await t.app.inject({ method: 'POST', url: '/api/pc/actions/build/run', payload: { command: 'calc.exe', args: ['/c'] } });
    assert.equal(smuggle.statusCode, 200);
    assert.equal(t.runner.calls.at(-1)!.command, 'C:\\tools\\build.exe');
    assert.ok(t.runner.calls.every((c) => c.command !== 'calc.exe'));
  } finally {
    await t.cleanup();
  }
});

test('invalid quick actions in config are skipped, lock always present', async () => {
  const t = await setup({}, [{ id: '../bad', name: 'x', command: 'x.exe', args: [] }, { id: 'lock', name: 'Fake lock', command: 'evil.exe', args: [] }]);
  try {
    const res = await t.app.inject({ method: 'GET', url: '/api/pc/actions' });
    assert.deepEqual(
      res.json().items.map((a: { id: string }) => a.id),
      ['lock', 'restart', 'shutdown'],
    );
  } finally {
    await t.cleanup();
  }
});

test('GET/PUT /api/pc/clipboard round trip; event without the text', async () => {
  const t = await setup();
  try {
    const get1 = await t.app.inject({ method: 'GET', url: '/api/pc/clipboard' });
    assert.equal(get1.statusCode, 200);
    assert.deepEqual(get1.json(), { text: 'initial', truncated: false });
    const put = await t.app.inject({ method: 'PUT', url: '/api/pc/clipboard', payload: { text: 'from phone 😀' } });
    assert.equal(put.statusCode, 200);
    assert.deepEqual(put.json(), { ok: true, length: 'from phone 😀'.length });
    assert.equal(t.getClip(), 'from phone 😀');
    const ev = t.events.find((e) => e.topic === 'pc.clipboard.changed');
    assert.ok(ev);
    assert.doesNotMatch(JSON.stringify(ev), /from phone/);
  } finally {
    await t.cleanup();
  }
});

test('PUT /api/pc/clipboard: validation and the 1 MB limit', async () => {
  const t = await setup();
  try {
    const missing = await t.app.inject({ method: 'PUT', url: '/api/pc/clipboard', payload: {} });
    assert.equal(missing.statusCode, 400);
    const wrongType = await t.app.inject({ method: 'PUT', url: '/api/pc/clipboard', payload: { text: { nested: true } } });
    assert.equal(wrongType.statusCode, 400);
    const exact = await t.app.inject({ method: 'PUT', url: '/api/pc/clipboard', payload: { text: 'a'.repeat(1024 * 1024) } });
    assert.equal(exact.statusCode, 200);
    const tooBig = await t.app.inject({ method: 'PUT', url: '/api/pc/clipboard', payload: { text: 'é'.repeat(600_000) } });
    assert.equal(tooBig.statusCode, 413);
    assert.equal(tooBig.json().error.code, 'text_too_large');
    const tooLong = await t.app.inject({ method: 'PUT', url: '/api/pc/clipboard', payload: { text: 'a'.repeat(1024 * 1024 + 1) } });
    assert.equal(tooLong.statusCode, 400);
    const huge = await t.app.inject({
      method: 'PUT',
      url: '/api/pc/clipboard',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ text: 'a'.repeat(9 * 1024 * 1024) }),
    });
    assert.equal(huge.statusCode, 413);
    assert.equal(huge.json().error.code, 'payload_too_large');
    assert.equal(t.getClip(), 'a'.repeat(1024 * 1024));
  } finally {
    await t.cleanup();
  }
});

test('clipboard backend failure → 503 clipboard_unavailable', async () => {
  const t = await setup({
    clipboard: {
      readText: async () => Promise.reject(new ClipboardError('OpenClipboard Failed')),
      writeText: async () => Promise.reject(new ClipboardError('OpenClipboard Failed')),
    },
  });
  try {
    const get = await t.app.inject({ method: 'GET', url: '/api/pc/clipboard' });
    assert.equal(get.statusCode, 503);
    assert.equal(get.json().error.code, 'clipboard_unavailable');
    const put = await t.app.inject({ method: 'PUT', url: '/api/pc/clipboard', payload: { text: 'x' } });
    assert.equal(put.statusCode, 503);
  } finally {
    await t.cleanup();
  }
});

test('default module wiring routes PowerShell clipboard/screen through the injected runner', async () => {
  const runner = new FakeRunner((req) => {
    const script = String(req.args.at(-1));
    if (script.includes('Get-Clipboard')) return result({ stdout: `F\n${Buffer.from('ps text').toString('base64')}` });
    if (script.includes('Set-Clipboard')) return result({ stdout: 'OK' });
    if (script.includes('CopyFromScreen')) return result({ exitCode: 3 });
    return result({ exitCode: 1 });
  });
  const t = await makeTestApp(createPcModule({ runner, spawn: fakeSpawn().spawn, killTree: () => {}, statusProbes: probes }));
  try {
    assert.deepEqual((await t.app.inject({ method: 'GET', url: '/api/pc/clipboard' })).json(), { text: 'ps text', truncated: false });
    assert.equal((await t.app.inject({ method: 'PUT', url: '/api/pc/clipboard', payload: { text: 'x' } })).statusCode, 200);
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/pc/screen' })).statusCode, 409);
    assert.ok(runner.calls.every((c) => /powershell\.exe$/i.test(c.command)));
  } finally {
    await t.cleanup();
  }
});
