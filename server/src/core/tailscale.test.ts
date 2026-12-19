import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getTailscaleIPv4,
  getTailscaleStatus,
  isTailscaleIPv4,
  normalizeDnsName,
  parseTailscaleStatus,
  probeTailscale,
  STATUS_MAX_BUFFER,
  type ExecFileFn,
} from './tailscale.ts';

function fakeExec(result: { stdout?: string; error?: Error & { stderr?: string; code?: string | number; stdout?: string } }) {
  const calls: { file: string; args: string[]; opts: unknown }[] = [];
  const exec: ExecFileFn = async (file, args, opts) => {
    calls.push({ file, args, opts });
    if (result.error) throw result.error;
    return { stdout: result.stdout ?? '' };
  };
  return { exec, calls };
}

test('runs `tailscale ip -4` without a shell, hidden, with a timeout', async () => {
  const f = fakeExec({ stdout: '100.101.102.103\n' });
  assert.deepEqual(await getTailscaleIPv4(f.exec), { ip: '100.101.102.103' });
  assert.deepEqual(f.calls, [{ file: 'tailscale', args: ['ip', '-4'], opts: { timeout: 5000, windowsHide: true } }]);
});

test('takes the first non-empty line (Windows line endings ok)', async () => {
  assert.deepEqual(await getTailscaleIPv4(fakeExec({ stdout: '\r\n100.64.0.1\r\n100.64.0.2\r\n' }).exec), { ip: '100.64.0.1' });
});

test('logged out / not installed → ip null with a reason, never throws', async () => {
  const loggedOut = Object.assign(new Error('Command failed'), { stderr: 'Tailscale is stopped.\nmore' });
  const r1 = await getTailscaleIPv4(fakeExec({ error: loggedOut }).exec);
  assert.equal(r1.ip, null);
  assert.match(r1.error!, /Tailscale is stopped\.$/);
  const missing = Object.assign(new Error('spawn tailscale ENOENT'), { code: 'ENOENT' });
  const r2 = await getTailscaleIPv4(fakeExec({ error: missing }).exec);
  assert.equal(r2.ip, null);
  assert.match(r2.error!, /ENOENT/);
});

test('empty or non-Tailscale output is refused (never binds a LAN / wildcard address)', async () => {
  for (const stdout of ['', '\n', '0.0.0.0', '192.168.1.5', '127.0.0.1', 'fd7a:115c:a1e0::1', 'garbage']) {
    const r = await getTailscaleIPv4(fakeExec({ stdout }).exec);
    assert.equal(r.ip, null, stdout);
    assert.ok(r.error);
  }
});

test('isTailscaleIPv4: CGNAT 100.64.0.0/10 only', () => {
  assert.equal(isTailscaleIPv4('100.64.0.0'), true);
  assert.equal(isTailscaleIPv4('100.127.255.255'), true);
  assert.equal(isTailscaleIPv4('100.63.255.255'), false);
  assert.equal(isTailscaleIPv4('100.128.0.0'), false);
  assert.equal(isTailscaleIPv4('0.0.0.0'), false);
  assert.equal(isTailscaleIPv4('100.64.0'), false);
});

test('a bare non-zero exit is reported readably', async () => {
  const r = await getTailscaleIPv4(fakeExec({ error: Object.assign(new Error('Command failed'), { code: 1 as unknown as string }) }).exec);
  assert.equal(r.error, 'tailscale ip -4 failed: exit code 1 (logged out or stopped?)');
});

// ---- tailscale status --json (auto-connect) ----
const runningStatus = (self: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ BackendState: 'Running', Self: self, ...extra });

test('status: Running → IPv4 + MagicDNS name (trailing dot and case normalized); IPv6 and public endpoints ignored', () => {
  const out = runningStatus({
    DNSName: 'Laptop-6OG3DFKL.tail1234.TS.net.',
    TailscaleIPs: ['fd7a:115c:a1e0::1', '100.101.102.103'],
    Addrs: ['223.181.99.200:15997', '192.168.1.12:41641'],
  });
  assert.deepEqual(parseTailscaleStatus(out), { kind: 'up', address: { ip: '100.101.102.103', dnsName: 'laptop-6og3dfkl.tail1234.ts.net' } });
});

test('status: falls back to the top-level TailscaleIPs; no MagicDNS → dnsName null', () => {
  const out = runningStatus({ DNSName: '' }, { TailscaleIPs: ['100.64.0.9'] });
  assert.deepEqual(parseTailscaleStatus(out), { kind: 'up', address: { ip: '100.64.0.9', dnsName: null } });
});

test('status: logged out / stopped / starting → down (the real logged-out output of this PC has BackendState NoState)', () => {
  for (const state of ['NoState', 'NeedsLogin', 'Stopped', 'Starting', 'NeedsMachineAuth']) {
    const r = parseTailscaleStatus(JSON.stringify({ BackendState: state, Self: { TailscaleIPs: null, DNSName: '' } }));
    assert.equal(r.kind, 'down', state);
  }
});

test('status: running without a valid Tailscale IPv4 → down; never a LAN/public/wildcard address', () => {
  for (const ips of [null, [], ['192.168.1.12'], ['0.0.0.0'], ['fd7a::1'], [42], ['100.128.0.1']]) {
    assert.equal(parseTailscaleStatus(runningStatus({ TailscaleIPs: ips })).kind, 'down', JSON.stringify(ips));
  }
});

test('status: garbage / wrong shapes → invalid', () => {
  for (const out of ['', 'not json', '[]', 'null', '42', '{}', '{"BackendState":5}']) {
    assert.equal(parseTailscaleStatus(out).kind, 'invalid', out);
  }
});

test('normalizeDnsName rejects anything that is not a plain DNS name (no injection into URLs)', () => {
  assert.equal(normalizeDnsName('pc.tail1.ts.net.'), 'pc.tail1.ts.net');
  for (const bad of [null, 5, '', '.', 'a..b', 'evil.com/x', 'a b.ts.net', 'x@y.ts.net', '-a.ts.net', 'a'.repeat(64) + '.ts.net', 'http://x']) {
    assert.equal(normalizeDnsName(bad), null, String(bad));
  }
});

test('getTailscaleStatus runs `tailscale status --json --peers=false` hidden, no shell, with timeout and buffer cap', async () => {
  const f = fakeExec({ stdout: runningStatus({ TailscaleIPs: ['100.64.1.1'], DNSName: 'pc.t.ts.net.' }) });
  const r = await getTailscaleStatus(f.exec);
  assert.equal(r.kind, 'up');
  assert.deepEqual(f.calls, [
    { file: 'tailscale', args: ['status', '--json', '--peers=false'], opts: { timeout: 5000, windowsHide: true, maxBuffer: STATUS_MAX_BUFFER } },
  ]);
});

test('getTailscaleStatus: non-zero exit with a parsable status still counts; ENOENT → down; other failures → invalid', async () => {
  const stopped = Object.assign(new Error('Command failed'), { code: 1, stdout: JSON.stringify({ BackendState: 'Stopped' }) });
  assert.equal((await getTailscaleStatus(fakeExec({ error: stopped }).exec)).kind, 'down');
  const missing = Object.assign(new Error('spawn tailscale ENOENT'), { code: 'ENOENT' });
  const r = await getTailscaleStatus(fakeExec({ error: missing }).exec);
  assert.deepEqual(r, { kind: 'down', error: 'tailscale is not installed (or not on PATH)' });
  const timeout = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
  assert.equal((await getTailscaleStatus(fakeExec({ error: timeout }).exec)).kind, 'invalid');
});

test('probeTailscale: status up → ip + dnsName with a single call', async () => {
  const f = fakeExec({ stdout: runningStatus({ TailscaleIPs: ['100.64.1.1'], DNSName: 'pc.t.ts.net.' }) });
  assert.deepEqual(await probeTailscale(f.exec), { ip: '100.64.1.1', dnsName: 'pc.t.ts.net' });
  assert.equal(f.calls.length, 1);
});

test('probeTailscale: status down (logged out) → no IP and no second spawn', async () => {
  const f = fakeExec({ stdout: JSON.stringify({ BackendState: 'NeedsLogin' }) });
  const r = await probeTailscale(f.exec);
  assert.equal(r.ip, null);
  assert.match(r.error!, /NeedsLogin/);
  assert.equal(f.calls.length, 1);
});

test('probeTailscale: unreadable status falls back to `tailscale ip -4`', async () => {
  const calls: string[][] = [];
  const exec: ExecFileFn = async (_file, args) => {
    calls.push(args);
    if (args[0] === 'status') throw Object.assign(new Error('flag provided but not defined: -peers'), { code: 2 });
    return { stdout: '100.70.0.5\n' };
  };
  assert.deepEqual(await probeTailscale(exec), { ip: '100.70.0.5', dnsName: null });
  assert.deepEqual(calls, [['status', '--json', '--peers=false'], ['ip', '-4']]);

  const bothFail: ExecFileFn = async () => {
    throw Object.assign(new Error('boom'), { code: 3 });
  };
  const r = await probeTailscale(bothFail);
  assert.equal(r.ip, null);
  assert.match(r.error!, /status --json failed: exit code 3; tailscale ip -4 failed/);
});
