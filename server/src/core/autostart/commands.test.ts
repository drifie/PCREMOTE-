import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autostartStatus, installAutostart, parseAutostartFlags, planInstall, runAutostartCommand, uninstallAutostart, type AutostartDeps, type AutostartFs } from './commands.ts';
import { supervisorPipe, TASK_NAME } from './paths.ts';
import { describeTaskResult, parseTaskStatus, STATUS_SCRIPT, type RunFn, type RunResult } from './scheduler.ts';

const DATA = 'C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote';
const ROOT = 'C:\\Users\\Nitin Kumar\\app\\server';
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const ENV = { USERNAME: 'Nitin Kumar', USERDOMAIN: 'LAPTOP-6OG3DFKL', SystemRoot: 'C:\\WINDOWS' };

interface Call {
  file: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  timeout: number;
  windowsHide: boolean;
}

/** Records every would-be child process; nothing is ever executed. */
function fakeRun(answer: (c: Call) => Partial<RunResult> | Error = () => ({})) {
  const calls: Call[] = [];
  const run: RunFn = async (file, args, opts) => {
    const c = { file, args, ...opts };
    calls.push(c);
    const a = answer(c);
    if (a instanceof Error) throw a;
    return { code: 0, stdout: '', stderr: '', ...a };
  };
  return { run, calls };
}

function memFs(existing: string[] = [NODE, `${ROOT}\\src\\core\\cli\\supervise.ts`]) {
  const files = new Map<string, string | Buffer>();
  const dirs = new Set<string>();
  const removed: string[] = [];
  const fs: AutostartFs = {
    mkdir: async (p) => void dirs.add(p),
    writeFile: async (p, d) => void files.set(p, d),
    removeFile: async (p) => void (removed.push(p), files.delete(p)),
    removeEmptyDir: async (p) => void (removed.push(p), dirs.delete(p)),
    exists: async (p) => existing.includes(p) || files.has(p),
  };
  return { fs, files, dirs, removed };
}

function deps(over: Partial<AutostartDeps> = {}) {
  const lines: string[] = [];
  const r = fakeRun();
  const m = memFs();
  const killed: number[] = [];
  const slept: number[] = [];
  const stopRequests: string[] = [];
  /** Everything uninstall did to a supervisor, in order. */
  const actions: string[] = [];
  const d: AutostartDeps = {
    dataDir: DATA,
    env: ENV,
    platform: 'win32',
    nodePath: NODE,
    serverRoot: ROOT,
    run: r.run,
    fs: m.fs,
    querySupervisor: async () => null,
    stopSupervisor: async (pipe) => (stopRequests.push(pipe), null),
    kill: (pid) => void killed.push(pid), // never a real kill
    sleep: async (ms) => void slept.push(ms),
    out: (l) => lines.push(l),
    ...over,
  };
  const { stopSupervisor, kill } = d;
  d.stopSupervisor = async (pipe) => (actions.push('stop'), stopSupervisor(pipe));
  d.kill = (pid) => (actions.push('kill'), kill(pid));
  return { d, lines, calls: r.calls, mem: m, killed, slept, stopRequests, actions, text: () => lines.join('\n') };
}

/** A status pipe that answers from a script; the last answer repeats. */
function scriptedSupervisor(answers: (Record<string, unknown> | null)[]) {
  let i = 0;
  const pipes: string[] = [];
  const query = async (pipe: string) => {
    pipes.push(pipe);
    return answers[Math.min(i++, answers.length - 1)];
  };
  return { query, pipes, calls: () => i };
}

const supStatus = (over: Record<string, unknown> = {}) => ({
  state: 'running',
  pid: 4242,
  childPid: 4343,
  restarts: 0,
  startedAt: '2026-12-18T08:00:00.000Z',
  childStartedAt: '2026-12-18T08:00:01.000Z',
  lastExit: null,
  nextRestartAt: null,
  watchParent: true,
  ...over,
});

const installedStatus = JSON.stringify({
  installed: true,
  state: 'Running',
  lastRunTime: '2026-12-18T08:00:00.0000000Z',
  lastTaskResult: 0x41301,
  nextRunTime: null,
  execute: 'C:\\WINDOWS\\System32\\wscript.exe',
  arguments: '//B //Nologo "x"',
});

// ---------- plan (pure) ----------

test('planInstall: supervisor command line, hidden launcher and task XML for the current user', () => {
  const p = planInstall({ dataDir: DATA, env: ENV, nodePath: NODE, serverRoot: ROOT });
  assert.equal(p.userId, 'LAPTOP-6OG3DFKL\\Nitin Kumar');
  assert.equal(
    p.commandLine,
    `"${NODE}" "${ROOT}\\src\\core\\cli\\supervise.ts" --data-dir "${DATA}" --watch-parent`,
  );
  assert.equal(p.taskCommand, 'C:\\WINDOWS\\System32\\wscript.exe');
  // //E:jscript: the engine doesn't depend on the .js file association (an editor may own it).
  assert.equal(p.taskArguments, `//B //Nologo //E:jscript "${DATA}\\autostart\\launch-hidden.js"`);
  assert.ok(p.taskXml.includes('<Arguments>//B //Nologo //E:jscript &quot;'));
  assert.match(p.taskXml, /<RunLevel>LeastPrivilege<\/RunLevel>/);
  assert.ok(p.taskXml.includes('<UserId>LAPTOP-6OG3DFKL\\Nitin Kumar</UserId>'));
  assert.ok(p.launcherScript.includes('shell.Run('));
  assert.ok(planInstall({ dataDir: DATA, env: ENV, nodePath: NODE, serverRoot: ROOT, proxied: true }).commandLine.endsWith('--watch-parent --proxied'));
});

test('planInstall: refuses relative / UNC / %-containing paths and a missing user', () => {
  const base = { dataDir: DATA, env: ENV, nodePath: NODE, serverRoot: ROOT };
  assert.throws(() => planInstall({ ...base, dataDir: 'PCRemote' }), /data folder must be an absolute local path/);
  assert.throws(() => planInstall({ ...base, serverRoot: '\\\\server\\share\\app' }), /absolute local path/);
  assert.throws(() => planInstall({ ...base, dataDir: 'C:\\%APPDATA%\\x' }), /contains "%"/);
  assert.throws(() => planInstall({ ...base, env: { USERDOMAIN: 'X' } }), /USERNAME is not set/);
  assert.equal(planInstall({ ...base, env: { USERNAME: 'me', COMPUTERNAME: 'PC' } }).userId, 'PC\\me');
});

// ---------- install ----------

test('install: writes launcher + UTF-16 XML into <dataDir>/autostart, then schtasks /Create by full path (no shell)', async () => {
  const t = deps();
  assert.equal(await installAutostart(t.d), 0);
  const launcher = `${DATA}\\autostart\\launch-hidden.js`;
  const xmlPath = `${DATA}\\autostart\\task.xml`;
  assert.ok(t.mem.dirs.has(`${DATA}\\autostart`));
  assert.match(String(t.mem.files.get(launcher)), /shell\.Run\(/);
  const xml = t.mem.files.get(xmlPath) as Buffer;
  assert.deepEqual([...xml.subarray(0, 2)], [0xff, 0xfe]);
  assert.match(xml.subarray(2).toString('utf16le'), /<LogonTrigger>/);
  assert.equal(t.calls.length, 1);
  assert.deepEqual(
    { file: t.calls[0].file, args: t.calls[0].args, windowsHide: t.calls[0].windowsHide },
    { file: 'C:\\WINDOWS\\System32\\schtasks.exe', args: ['/Create', '/TN', TASK_NAME, '/XML', xmlPath, '/F'], windowsHide: true },
  );
  assert.ok(t.calls[0].timeout > 0);
  assert.match(t.text(), /Auto-start installed: task "PC Remote" for LAPTOP-6OG3DFKL\\Nitin Kumar/);
  assert.match(t.text(), /logs\\pc-remote\.log/);
});

test('install: Task Scheduler refusal → exit 1 with its message', async () => {
  const t = deps({ run: fakeRun(() => ({ code: 1, stderr: 'ERROR: Access is denied.\r\n' })).run });
  assert.equal(await installAutostart(t.d), 1);
  assert.match(t.text(), /refused the task \(exit 1\): ERROR: Access is denied\./);
});

test('install: not Windows / unsafe path / missing node or supervisor → nothing written, nothing run', async () => {
  for (const [over, want] of [
    [{ platform: 'linux' as const }, /only works on Windows/],
    [{ dataDir: 'C:\\50%\\x' }, /contains "%"/],
    [{ nodePath: 'C:\\missing\\node.exe' }, /node\.exe not found/],
    [{ serverRoot: 'C:\\elsewhere' }, /supervisor not found/],
  ] as const) {
    const t = deps(over);
    assert.equal(await installAutostart(t.d), 1);
    assert.match(t.text(), want);
    assert.equal(t.calls.length, 0);
    assert.equal(t.mem.files.size, 0);
  }
});

test('install --proxied: checks HTTPS_PROXY in the logon environment read-only (reg query), never prints its value', async () => {
  const regKeys = (calls: Call[]) => calls.filter((c) => c.file.endsWith('reg.exe')).map((c) => c.args);
  // Set for the user → no warning, machine key not even needed.
  const userHas = fakeRun((c) =>
    c.file.endsWith('reg.exe') && c.args[1] === 'HKCU\\Environment'
      ? { stdout: '\r\nHKEY_CURRENT_USER\\Environment\r\n    HTTPS_PROXY    REG_SZ    http://user:secret@proxy:1\r\n' }
      : {},
  );
  const ok = deps({ run: userHas.run, proxied: true });
  assert.equal(await installAutostart(ok.d), 0);
  assert.deepEqual(regKeys(userHas.calls), [['query', 'HKCU\\Environment', '/v', 'HTTPS_PROXY']]);
  assert.equal(userHas.calls.find((c) => c.file.endsWith('reg.exe'))!.file, 'C:\\WINDOWS\\System32\\reg.exe');
  assert.match(ok.text(), /Proxy: +on/);
  assert.doesNotMatch(ok.text(), /WARNING|secret/);

  // Only exported in this shell → clear warning, both keys checked.
  const none = fakeRun((c) => (c.file.endsWith('reg.exe') ? { code: 1, stderr: 'ERROR: The system was unable to find the specified registry key or value.' } : {}));
  const shellOnly = deps({ run: none.run, proxied: true, env: { ...ENV, HTTPS_PROXY: 'http://user:secret@proxy:1' } });
  assert.equal(await installAutostart(shellOnly.d), 0, 'installed anyway: notifications then go out directly');
  assert.deepEqual(regKeys(none.calls).map((a) => a[1]), ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']);
  assert.match(shellOnly.text(), /WARNING: HTTPS_PROXY is not set in your Windows environment/);
  assert.match(shellOnly.text(), /set in this shell only/);
  assert.match(shellOnly.text(), /sends notifications directly/);
  assert.doesNotMatch(shellOnly.text(), /proxy_required/);
  assert.doesNotMatch(shellOnly.text(), /secret/);

  // Machine-wide value counts too; reg.exe that can't run → "could not check" warning.
  const machine = fakeRun((c) =>
    c.file.endsWith('reg.exe') ? (c.args[1].startsWith('HKLM') ? { stdout: '    HTTPS_PROXY    REG_EXPAND_SZ    http://p:1\r\n' } : { code: 1 }) : {},
  );
  const m = deps({ run: machine.run, proxied: true });
  assert.equal(await installAutostart(m.d), 0);
  assert.doesNotMatch(m.text(), /WARNING/);
  const broken = fakeRun((c) => (c.file.endsWith('reg.exe') ? new Error('spawn reg.exe ENOENT') : {}));
  const b = deps({ run: broken.run, proxied: true });
  assert.equal(await installAutostart(b.d), 0);
  assert.match(b.text(), /WARNING: could not check whether HTTPS_PROXY is set/);

  // Not proxied → no registry access at all.
  const plain = deps();
  assert.equal(await installAutostart(plain.d), 0);
  assert.equal(regKeys(plain.calls).length, 0);
  assert.doesNotMatch(plain.text(), /Proxy:/);
});

// ---------- uninstall ----------

test('uninstall: ends the running task, deletes it, removes only the generated files; logs kept', async () => {
  const r = fakeRun((c) => (c.file.endsWith('powershell.exe') ? { stdout: installedStatus } : {}));
  const t = deps({ run: r.run });
  assert.equal(await uninstallAutostart(t.d), 0);
  assert.deepEqual(
    r.calls.map((c) => [c.file.split('\\').at(-1), ...c.args.slice(0, 3)]),
    [
      ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command'],
      ['schtasks.exe', '/End', '/TN', TASK_NAME],
      ['schtasks.exe', '/Delete', '/TN', TASK_NAME],
    ],
  );
  assert.deepEqual(r.calls[2].args, ['/Delete', '/TN', TASK_NAME, '/F']);
  assert.deepEqual(t.mem.removed, [`${DATA}\\autostart\\launch-hidden.js`, `${DATA}\\autostart\\task.xml`, `${DATA}\\autostart`]);
  assert.match(t.text(), /Auto-start removed/);
  assert.match(t.text(), /Logs are kept/);
});

test('uninstall: an auto-started supervisor still running is asked to stop on its pipe (clean server shutdown), not killed', async () => {
  const r = fakeRun((c) => (c.file.endsWith('powershell.exe') ? { stdout: installedStatus } : {}));
  const sup = scriptedSupervisor([supStatus()]);
  const stopped: string[] = [];
  const t = deps({
    run: r.run,
    querySupervisor: sup.query,
    stopSupervisor: async (pipe) => (stopped.push(pipe), supStatus({ state: 'stopping' })),
  });
  assert.equal(await uninstallAutostart(t.d), 0);
  assert.deepEqual(stopped, [supervisorPipe(DATA)], 'one stop request on its pipe');
  assert.deepEqual(t.actions, ['stop']);
  assert.deepEqual(t.killed, []);
  assert.deepEqual(t.slept, [], 'no waiting: it obeyed at once');
  assert.match(t.text(), /has stopped \(or is finishing its clean shutdown\)/);

  // Gone before it could answer → nothing more to do.
  const gone = deps({ run: r.run, querySupervisor: scriptedSupervisor([supStatus(), null]).query });
  assert.equal(await uninstallAutostart(gone.d), 0);
  assert.deepEqual(gone.stopRequests, [supervisorPipe(DATA)]);
  assert.deepEqual(gone.killed, []);
  assert.match(gone.text(), /has stopped/);

  // Already on its way out (noticed the ended task itself) → not even asked.
  const leaving = deps({ run: r.run, querySupervisor: scriptedSupervisor([supStatus({ state: 'stopping' })]).query });
  assert.equal(await uninstallAutostart(leaving.d), 0);
  assert.deepEqual(leaving.actions, []);
});

test('uninstall: stop request ignored (e.g. an older supervisor) → waits, then ends it as a last resort and says the server died too', async () => {
  const r = fakeRun((c) => (c.file.endsWith('powershell.exe') ? { stdout: installedStatus } : {}));
  const sup = scriptedSupervisor([supStatus()]);
  const t = deps({ run: r.run, querySupervisor: sup.query, stopSupervisor: async () => supStatus(), stopWaitMs: 3_000 });
  assert.equal(await uninstallAutostart(t.d), 0);
  assert.deepEqual(t.actions, ['stop', 'kill'], 'graceful request first, kill only after');
  assert.deepEqual(t.slept, [1_000, 1_000, 1_000], 'gave it time to stop first');
  assert.deepEqual(t.killed, [4242]);
  assert.match(t.text(), /did not stop when asked; ended its supervisor \(pid 4242\)/);
  assert.match(t.text(), /Windows ended the server with it \(no clean shutdown\)/);
  assert.doesNotMatch(t.text(), /shuts down on its own/);
  const order = r.calls.map((c) => c.args[0]);
  assert.deepEqual(order.slice(-2), ['/End', '/Delete'], 'task ended and deleted before the kill');

  // Stopping while we wait → nothing killed.
  const late = deps({
    run: r.run,
    querySupervisor: scriptedSupervisor([supStatus(), supStatus(), supStatus({ state: 'stopping' })]).query,
    stopSupervisor: async () => supStatus(),
  });
  assert.equal(await uninstallAutostart(late.d), 0);
  assert.deepEqual(late.killed, []);
  assert.deepEqual(late.slept, [1_000, 1_000]);

  // Kill failing: reported, uninstall still succeeds and cleans up.
  const failing = deps({
    run: r.run,
    querySupervisor: scriptedSupervisor([supStatus()]).query,
    stopSupervisor: async () => supStatus(),
    stopWaitMs: 0,
    kill: () => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    },
  });
  assert.equal(await uninstallAutostart(failing.d), 0);
  assert.match(failing.text(), /Could not end the auto-started PC Remote supervisor \(pid 4242\): kill EPERM/);
  assert.equal(failing.mem.removed.length, 3);
});

test('uninstall: a supervisor started by hand (no watchParent) or an odd status is never killed', async () => {
  const r = fakeRun((c) => (c.file.endsWith('powershell.exe') ? { stdout: installedStatus } : {}));
  for (const answer of [supStatus({ watchParent: false }), supStatus({ watchParent: undefined }), { pid: 'x' }, { state: 'running', pid: -1, watchParent: true }]) {
    const t = deps({ run: r.run, querySupervisor: scriptedSupervisor([answer]).query });
    assert.equal(await uninstallAutostart(t.d), 0);
    assert.deepEqual(t.killed, [], JSON.stringify(answer));
    assert.deepEqual(t.actions, [], 'not even asked to stop');
    assert.deepEqual(t.slept, []);
  }
});

test('uninstall: not installed → no schtasks call, still cleans up, exit 0', async () => {
  const r = fakeRun(() => ({ stdout: '{"installed":false}\r\n' }));
  const t = deps({ run: r.run });
  assert.equal(await uninstallAutostart(t.d), 0);
  assert.equal(r.calls.length, 1);
  assert.match(t.text(), /was not installed/);
});

test('uninstall: delete refused while the task exists → exit 1', async () => {
  const r = fakeRun((c) => (c.file.endsWith('powershell.exe') ? { stdout: installedStatus } : c.args[0] === '/Delete' ? { code: 1, stderr: 'ERROR: Access is denied.' } : {}));
  const t = deps({ run: r.run });
  assert.equal(await uninstallAutostart(t.d), 1);
  assert.match(t.text(), /refused to remove/);
  assert.deepEqual(t.mem.removed, [], 'files kept while the task still points at them');
});

test('uninstall: status unreadable → still tries to delete; a failing delete then is not an error', async () => {
  const r = fakeRun((c) => (c.file.endsWith('powershell.exe') ? new Error('spawn powershell ENOENT') : c.args[0] === '/Delete' ? { code: 1, stderr: 'ERROR: The system cannot find the file specified.' } : {}));
  const t = deps({ run: r.run });
  assert.equal(await uninstallAutostart(t.d), 0);
  assert.ok(r.calls.some((c) => c.args[0] === '/Delete'));
  assert.match(t.text(), /may not exist/);
});

// ---------- status (read-only) ----------

test('status: PowerShell query is read-only, task name passed via env (not pasted into the script)', async () => {
  const r = fakeRun(() => ({ stdout: installedStatus }));
  const t = deps({
    run: r.run,
    querySupervisor: async (pipe) => {
      assert.equal(pipe, supervisorPipe(DATA));
      return { state: 'running', pid: 10, childPid: 11, restarts: 2, startedAt: '2026-12-18T08:00:00.000Z', lastExit: { code: 1, signal: null, at: 'x' } };
    },
  });
  assert.equal(await autostartStatus(t.d), 0);
  assert.equal(r.calls.length, 1);
  const c = r.calls[0];
  assert.equal(c.file, 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(c.args, ['-NoProfile', '-NonInteractive', '-Command', STATUS_SCRIPT]);
  assert.equal(c.env?.PCR_TASK_NAME, TASK_NAME);
  assert.ok(!STATUS_SCRIPT.includes(TASK_NAME));
  for (const verb of ['Register-', 'Unregister-', 'Set-', 'Start-', 'Stop-', 'Enable-', 'Disable-', 'New-']) {
    assert.ok(!STATUS_SCRIPT.includes(verb), `status script must not use ${verb}`);
  }
  assert.match(t.text(), /installed, running — running now/);
  assert.match(t.text(), /supervisor pid 10, server pid 11/);
  assert.match(t.text(), /Restarts:\s+2/);
});

test('status: not installed / unreadable / --json', async () => {
  const none = deps({ run: fakeRun(() => ({ stdout: '{"installed":false}' })).run });
  await autostartStatus(none.d);
  assert.match(none.text(), /not installed/);
  assert.match(none.text(), /no auto-started instance running/);

  const broken = deps({ run: fakeRun(() => ({ code: 1, stderr: 'Get-ScheduledTask : boom' })).run });
  await autostartStatus(broken.d);
  assert.match(broken.text(), /could not be read \(Get-ScheduledTask : boom\)/);

  const j = deps({ run: fakeRun(() => ({ stdout: installedStatus })).run, json: true });
  await autostartStatus(j.d);
  const report = JSON.parse(j.text()) as { task: { installed: boolean; state: string }; supervisor: null; logFile: string };
  assert.equal(report.task.installed, true);
  assert.equal(report.task.state, 'Running');
  assert.equal(report.supervisor, null);
  assert.match(report.logFile, /pc-remote\.log$/);
});

test('parseTaskStatus / describeTaskResult', () => {
  assert.deepEqual(parseTaskStatus('WARNING: noise\r\n{"installed":false}\r\n'), { installed: false });
  const s = parseTaskStatus(installedStatus);
  assert.equal(s.installed && s.lastTaskResult, 0x41301);
  assert.throws(() => parseTaskStatus('not json'));
  assert.throws(() => parseTaskStatus('{"installed":"yes"}'));
  assert.equal(describeTaskResult(0), 'last run finished OK');
  assert.equal(describeTaskResult(267011), 'has not run yet');
  assert.equal(describeTaskResult(-2147020576), 'was refused (e.g. user not logged on)');
  assert.equal(describeTaskResult(5), 'last result 0x5');
});

test('runAutostartCommand: unknown command → usage, exit 2, nothing run', async () => {
  const t = deps();
  assert.equal(await runAutostartCommand('nuke', t.d), 2);
  assert.equal(await runAutostartCommand(undefined, t.d), 2);
  assert.match(t.text(), /Usage:/);
  assert.match(t.text(), /npm run autostart:install -- --proxied/);
  assert.equal(t.calls.length, 0);
});

test('parseAutostartFlags: --proxied via argv or via npm (npm_config_proxied when `--` was left out)', () => {
  assert.deepEqual(parseAutostartFlags([], {}), { proxied: false, json: false });
  assert.deepEqual(parseAutostartFlags(['--proxied'], {}), { proxied: true, json: false });
  assert.deepEqual(parseAutostartFlags([], { npm_config_proxied: 'true' }), { proxied: true, json: false });
  assert.deepEqual(parseAutostartFlags([], { npm_config_proxied: '' }), { proxied: false, json: false });
  assert.deepEqual(parseAutostartFlags(['--json'], {}), { proxied: false, json: true });
});
