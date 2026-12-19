import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { buildLauncherScript, jscriptString } from './launcher.ts';
import { autostartPaths, mainEntry, supervisorEntry, supervisorPipe, systemProgram } from './paths.ts';
import { assertNoEnvExpansion, buildCommandLine, quoteWindowsArg, UnsafeArgumentError } from './quote.ts';
import { buildTaskXml, encodeTaskXml, escapeXml } from './task-xml.ts';

// ---------- quoting ----------

test('quoteWindowsArg: plain args untouched; spaces, quotes, trailing backslashes escaped per Windows rules', () => {
  assert.equal(quoteWindowsArg('--watch-parent'), '--watch-parent');
  assert.equal(quoteWindowsArg('C:\\nodejs\\node.exe'), 'C:\\nodejs\\node.exe');
  assert.equal(quoteWindowsArg(''), '""');
  assert.equal(quoteWindowsArg('C:\\Users\\Nitin Kumar\\x'), '"C:\\Users\\Nitin Kumar\\x"');
  assert.equal(quoteWindowsArg('C:\\Users\\Nitin Kumar\\'), '"C:\\Users\\Nitin Kumar\\\\"');
  assert.equal(quoteWindowsArg('say "hi"'), '"say \\"hi\\""');
  assert.equal(quoteWindowsArg('a\\"b'), '"a\\\\\\"b"');
  assert.equal(quoteWindowsArg('tab\there'), '"tab\there"');
});

test('quoting refuses NUL / line breaks; command line refuses quotes in the program path', () => {
  for (const bad of ['a\nb', 'a\rb', 'a\0b']) assert.throws(() => quoteWindowsArg(bad), UnsafeArgumentError);
  assert.throws(() => buildCommandLine('C:\\a"b.exe', []), UnsafeArgumentError);
  assert.throws(() => buildCommandLine('', []), UnsafeArgumentError);
  assert.equal(buildCommandLine('C:\\Program Files\\nodejs\\node.exe', ['x y', 'z']), '"C:\\Program Files\\nodejs\\node.exe" "x y" z');
});

test('assertNoEnvExpansion: "%" would be expanded by Task Scheduler / WScript → refused with the value named', () => {
  assert.doesNotThrow(() => assertNoEnvExpansion('data folder', 'C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote'));
  assert.throws(() => assertNoEnvExpansion('data folder', 'C:\\%USERPROFILE%\\x'), /data folder contains "%"/);
});

test('quoting round-trips through the real Windows argv parser (spawns node only, no shell)', { skip: process.platform !== 'win32' }, async () => {
  const tricky = ['C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote', 'C:\\dir with space\\', 'a"b', 'back\\\\slash"', '', 'ünïcødé ✓', '&|<>^'];
  const script = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
  // Verbatim: the command line is "<file> <our args>" unquoted. "node" (found on PATH by libuv) keeps the first
  // token free of spaces, so what node.exe parses is exactly what buildCommandLine produced for the arguments.
  const args = buildCommandLine('node', ['-e', script, '--', ...tricky]).slice('node '.length);
  const out = await new Promise<string>((resolve, reject) => {
    execFile('node', [args], { windowsVerbatimArguments: true, windowsHide: true, timeout: 10_000, shell: false }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });
  assert.deepEqual(JSON.parse(out), tricky);
});

// ---------- paths ----------

test('paths: everything generated lives in <dataDir>/autostart, logs in <dataDir>/logs; system programs by full path', () => {
  const p = autostartPaths('C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote');
  assert.match(p.launcher, /PCRemote[\\/]autostart[\\/]launch-hidden\.js$/);
  assert.match(p.taskXml, /PCRemote[\\/]autostart[\\/]task\.xml$/);
  assert.match(p.logFile, /PCRemote[\\/]logs[\\/]pc-remote\.log$/);
  assert.match(supervisorEntry('C:\\app\\server'), /server[\\/]src[\\/]core[\\/]cli[\\/]supervise\.ts$/);
  assert.match(mainEntry('C:\\app\\server'), /server[\\/]src[\\/]main\.ts$/);
  assert.equal(systemProgram({ SystemRoot: 'D:\\Win' }, 'schtasks.exe'), 'D:\\Win\\System32\\schtasks.exe');
  assert.equal(systemProgram({}, 'wscript.exe'), 'C:\\Windows\\System32\\wscript.exe');
});

test('supervisorPipe: one per data dir, case-insensitive, a valid local pipe name', () => {
  const a = supervisorPipe('C:\\Users\\X\\PCRemote');
  assert.match(a, /^\\\\\.\\pipe\\pc-remote-supervisor-[0-9a-f]{16}$/);
  assert.equal(supervisorPipe('c:\\users\\x\\pcremote'), a);
  assert.notEqual(supervisorPipe('C:\\Other'), a);
});

// ---------- task XML ----------

const def = {
  userId: 'LAPTOP\\Nitin Kumar',
  command: 'C:\\Windows\\System32\\wscript.exe',
  arguments: '//B //Nologo //E:jscript "C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote\\autostart\\launch-hidden.js"',
  workingDirectory: 'C:\\Users\\Nitin Kumar\\app\\server',
  description: 'PC Remote <auto-start> & co',
};

test('task XML: logon trigger + principal for this user only, interactive, NOT elevated, no password', () => {
  const xml = buildTaskXml(def);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-16"\?>\r\n<Task version="1\.2" xmlns="http:\/\/schemas\.microsoft\.com\/windows\/2004\/02\/mit\/task">/);
  assert.match(xml, /<LogonTrigger>\s*<Enabled>true<\/Enabled>\s*<UserId>LAPTOP\\Nitin Kumar<\/UserId>\s*<\/LogonTrigger>/);
  assert.match(xml, /<Principal id="Author">\s*<UserId>LAPTOP\\Nitin Kumar<\/UserId>\s*<LogonType>InteractiveToken<\/LogonType>\s*<RunLevel>LeastPrivilege<\/RunLevel>/);
  assert.doesNotMatch(xml, /HighestAvailable|Password|S4U|ServiceAccount|SYSTEM|BootTrigger/);
  assert.equal((xml.match(/<Triggers>/g) ?? []).length, 1);
  assert.equal((xml.match(/<Exec>/g) ?? []).length, 1);
});

test('task XML: runs forever, on battery too, one instance, restart backstop; hidden launcher action', () => {
  const xml = buildTaskXml(def);
  for (const want of [
    '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '<StartWhenAvailable>true</StartWhenAvailable>',
    '<StopOnIdleEnd>false</StopOnIdleEnd>',
    '<RestartOnFailure>',
    '<Interval>PT1M</Interval>',
    '<Command>C:\\Windows\\System32\\wscript.exe</Command>',
    '<Arguments>//B //Nologo //E:jscript &quot;C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote\\autostart\\launch-hidden.js&quot;</Arguments>',
    '<WorkingDirectory>C:\\Users\\Nitin Kumar\\app\\server</WorkingDirectory>',
    '<Description>PC Remote &lt;auto-start&gt; &amp; co</Description>',
  ]) {
    assert.ok(xml.includes(want), want);
  }
  assert.ok(!/[^\r]\n/.test(xml), 'CRLF line endings throughout');
});

test('task XML: escaping blocks element injection; XML-illegal characters are refused', () => {
  const evil = buildTaskXml({ ...def, userId: 'x</UserId><RunLevel>HighestAvailable</RunLevel><UserId>y' });
  assert.doesNotMatch(evil, /<RunLevel>HighestAvailable/);
  assert.equal(escapeXml(`a&b<c>d"e'f`), 'a&amp;b&lt;c&gt;d&quot;e&apos;f');
  assert.throws(() => escapeXml('bad\u0001'), UnsafeArgumentError);
});

test('encodeTaskXml: UTF-16 LE with BOM (the format schtasks /XML expects); non-ASCII survives', () => {
  const buf = encodeTaskXml('<a>ñ✓</a>');
  assert.deepEqual([...buf.subarray(0, 2)], [0xff, 0xfe]);
  assert.equal(buf.subarray(2).toString('utf16le'), '<a>ñ✓</a>');
});

// ---------- launcher ----------

test('jscriptString: pure ASCII output, quotes/backslashes/non-ASCII/line separators escaped', () => {
  assert.equal(jscriptString('C:\\a "b"'), '"C:\\\\a \\"b\\""');
  assert.equal(jscriptString('ü\u2028\n'), '"\\u00fc\\u2028\\u000a"');
  assert.equal(jscriptString('😀'), '"\\ud83d\\ude00"');
  assert.match(jscriptString('नितिन'), /^"[\x20-\x7e]*"$/);
  // What JScript would read back (JS string-literal rules are the same for these escapes):
  for (const s of ['C:\\Users\\Nitin Kumar\\x', 'नितिन "q" \\ ✓ 😀', '\u2028\u2029\t']) assert.equal(JSON.parse(jscriptString(s)), s);
});

test('launcher: runs the supervisor hidden (window style 0), waits, returns its exit code', () => {
  const commandLine = buildCommandLine('C:\\Program Files\\nodejs\\node.exe', [
    'C:\\Users\\Nitin Kumar\\app\\server\\src\\core\\cli\\supervise.ts',
    '--data-dir',
    'C:\\Users\\Nitin Kumar\\AppData\\Local\\PCRemote',
    '--watch-parent',
  ]);
  const js = buildLauncherScript({ commandLine, workingDirectory: 'C:\\Users\\Nitin Kumar\\app\\server' });
  assert.match(js, /new ActiveXObject\("WScript\.Shell"\)/);
  assert.match(js, /shell\.CurrentDirectory = "C:\\\\Users\\\\Nitin Kumar\\\\app\\\\server";/);
  assert.match(js, /var exitCode = shell\.Run\(".*", 0, true\);/);
  assert.match(js, /WScript\.Quit\(exitCode\);/);
  assert.match(js, /^[\x09\x0a\x0d\x20-\x7e]*$/, 'pure ASCII file');
  assert.doesNotThrow(() => new Function(js), 'valid script syntax (JScript is a JavaScript dialect)');
  const literal = /shell\.Run\((".*"), 0, true\)/.exec(js)![1];
  assert.equal(JSON.parse(literal), commandLine);
});

test('launcher: "%" anywhere is refused (WScript.Shell.Run would expand it)', () => {
  assert.throws(() => buildLauncherScript({ commandLine: 'node "%TEMP%\\x"', workingDirectory: 'C:\\x' }), UnsafeArgumentError);
  assert.throws(() => buildLauncherScript({ commandLine: 'node', workingDirectory: 'C:\\%x%' }), UnsafeArgumentError);
});
