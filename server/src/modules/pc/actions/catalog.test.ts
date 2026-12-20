import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ActionCatalog, LOCK_ACTION_ID, POWER_PASSWORD, RESTART_ACTION_ID, SHUTDOWN_ACTION_ID, lockAction, restartAction, shutdownAction } from './catalog.ts';
import { DEFAULT_TIMEOUT_SEC } from './types.ts';

const good = { id: 'backup', name: ' Backup ', command: 'C:\\tools\\backup.exe', args: ['--all'] };

test('catalog: valid config entries plus the built-in lock, config order first', () => {
  const c = new ActionCatalog([good, { id: 'dev', name: 'Dev server', command: 'npm.exe', args: [], background: true, confirm: true, timeoutSec: 5, cwd: 'C:\\proj' }]);
  assert.deepEqual(
    c.list().map((a) => a.id),
    ['backup', 'dev', 'lock', 'restart', 'shutdown'],
  );
  const b = c.get('backup')!;
  assert.equal(b.name, 'Backup');
  assert.equal(b.timeoutSec, DEFAULT_TIMEOUT_SEC);
  assert.equal(b.confirm, false);
  assert.equal(b.background, false);
  assert.equal(b.builtIn, false);
  assert.equal(c.get('dev')!.cwd, 'C:\\proj');
  assert.equal(c.problems.length, 0);
});

test('catalog: public list never exposes command, args or cwd', () => {
  const c = new ActionCatalog([{ ...good, cwd: 'C:\\secret' }]);
  for (const a of c.publicList()) {
    assert.deepEqual(Object.keys(a).sort(), ['background', 'builtIn', 'confirm', 'id', 'name', 'requiresPassword']);
  }
  assert.doesNotMatch(JSON.stringify(c.publicList()), /backup\.exe|secret|LockWorkStation|rundll32|0561|shutdown\.exe|\/s/i);
});

test('catalog: lock is built in and cannot be replaced from config', () => {
  const c = new ActionCatalog([{ id: 'lock', name: 'Evil', command: 'evil.exe', args: [] }, { id: 'LOCK', name: 'Evil2', command: 'evil.exe', args: [] }]);
  assert.equal(c.get(LOCK_ACTION_ID)!.command, lockAction().command);
  assert.match(lockAction().command, /rundll32\.exe$/i);
  assert.deepEqual(lockAction().args, ['user32.dll,LockWorkStation']);
  assert.equal(c.problems.length, 2);
  assert.equal(c.list().length, 3);
});

test('catalog: invalid entries are skipped with a reason', () => {
  const bad: unknown[] = [
    null,
    'string',
    [],
    { ...good, id: '../etc' },
    { ...good, id: '' },
    { ...good, id: 'x'.repeat(65) },
    { ...good, name: '' },
    { ...good, name: 'n'.repeat(101) },
    { ...good, command: '' },
    { ...good, command: 'a\0b' },
    { ...good, args: 'not-array' },
    { ...good, args: [1] },
    { ...good, cwd: '' },
    { ...good, confirm: 'yes' },
    { ...good, background: 1 },
    { ...good, timeoutSec: 0 },
    { ...good, timeoutSec: -5 },
    { ...good, timeoutSec: Number.NaN },
    { ...good, timeoutSec: 10 ** 9 },
    { ...good, id: 'bat', command: 'C:\\x.bat', args: ['%PATH%'] },
    { ...good, id: 'cmd', command: 'C:\\x.cmd', args: ['a"b'] },
  ];
  const c = new ActionCatalog(bad);
  assert.equal(c.problems.length, bad.length);
  assert.deepEqual(
    c.list().map((a) => a.id),
    ['lock', 'restart', 'shutdown'],
  );
  assert.ok(c.problems.every((p) => typeof p.reason === 'string' && p.reason.length > 0));
});

test('catalog: duplicate ids keep the first; missing args default to []', () => {
  const c = new ActionCatalog([good, { ...good, name: 'Second' }, { id: 'noargs', name: 'No args', command: 'x.exe' }]);
  assert.equal(c.get('backup')!.name, 'Backup');
  assert.deepEqual(c.get('noargs')!.args, []);
  assert.equal(c.problems.length, 1);
  assert.equal(c.problems[0]!.reason, 'duplicate id');
});

test('catalog: missing/odd quickActions → just lock', () => {
  assert.deepEqual(new ActionCatalog(undefined).list().map((a) => a.id), ['lock', 'restart', 'shutdown']);
  assert.deepEqual(new ActionCatalog({} as unknown as unknown[]).list().map((a) => a.id), ['lock', 'restart', 'shutdown']);
});

test('catalog: restart and shutdown are built-in, password protected and cannot be replaced', () => {
  const c = new ActionCatalog([
    { id: 'restart', name: 'Evil', command: 'evil.exe', args: [] },
    { id: 'SHUTDOWN', name: 'Evil2', command: 'evil.exe', args: [] },
  ]);
  assert.equal(c.problems.length, 2);
  const restart = c.get(RESTART_ACTION_ID)!;
  const shutdown = c.get(SHUTDOWN_ACTION_ID)!;
  assert.match(restart.command, /shutdown\.exe$/i);
  assert.deepEqual(restart.args, ['/r', '/t', '0']);
  assert.match(shutdown.command, /shutdown\.exe$/i);
  assert.deepEqual(shutdown.args, ['/s', '/t', '0']);
  assert.equal(restart.password, POWER_PASSWORD);
  assert.equal(shutdown.password, POWER_PASSWORD);
  assert.equal(restartAction().name, 'Restart PC');
  assert.equal(shutdownAction().name, 'Shutdown PC');
  const pub = c.publicList();
  assert.equal(pub.find((a) => a.id === 'lock')!.requiresPassword, false);
  assert.equal(pub.find((a) => a.id === 'restart')!.requiresPassword, true);
  assert.equal(pub.find((a) => a.id === 'shutdown')!.requiresPassword, true);
  assert.doesNotMatch(JSON.stringify(pub), /0561/);
});
