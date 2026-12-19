import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOOT_EVENT_QUERY, BOOT_EVENT_TIMEOUT_MS, bootEventArgs, parseBootEventTime, readBootEventTime, type BootEventExec } from './boot-event.ts';

// Shape of real `wevtutil qe System /q:… /c:1 /rd:true /f:xml` output (Kernel-Boot 27).
const XML =
  "<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><Provider Name='Microsoft-Windows-Kernel-Boot' " +
  "Guid='{15ca44ff-4d7a-4baa-bba5-0998955e531e}'/><EventID>27</EventID><Version>1</Version><Level>4</Level><Task>33</Task>" +
  "<TimeCreated SystemTime='2026-12-18T04:10:23.9841355Z'/><EventRecordID>51688</EventRecordID><Channel>System</Channel>" +
  "<Computer>PC</Computer></System><EventData><Data Name='BootType'>1</Data></EventData></Event>\r\n";

test('parseBootEventTime: TimeCreated (7 fractional digits, UTC) → ms; anything else → null', () => {
  assert.equal(parseBootEventTime(XML), Date.parse('2026-12-18T04:10:23.984Z'));
  assert.equal(parseBootEventTime(`<TimeCreated SystemTime="2026-12-18T04:10:23Z"/>`), Date.parse('2026-12-18T04:10:23Z'));
  for (const bad of ['', 'No events', "<TimeCreated SystemTime='yesterday'/>", "<TimeCreated SystemTime='2026-13-45T99:99:99Z'/>", "<TimeCreated SystemTime='2026-12-18T04:10:23'/>"]) {
    assert.equal(parseBootEventTime(bad), null, bad);
  }
});

test('parseBootEventTime: full boot (0) and Fast Startup (1) count; a hibernate resume (2) or unknown type is not a boot', () => {
  const withType = (t: string) => XML.replace("<Data Name='BootType'>1</Data>", `<Data Name='BootType'>${t}</Data>`);
  assert.equal(parseBootEventTime(withType('0')), Date.parse('2026-12-18T04:10:23.984Z'));
  assert.equal(parseBootEventTime(withType('1')), Date.parse('2026-12-18T04:10:23.984Z'));
  assert.equal(parseBootEventTime(withType('2')), null, 'resume from hibernation');
  assert.equal(parseBootEventTime(withType('7')), null);
  assert.equal(parseBootEventTime(withType('2').replace('</EventData>', "<Data Name='LoadOptions'> NOEXECUTE=OPTIN</Data></EventData>")), null);
});

test('bootEventArgs: newest Kernel-Boot event 27 of BootType 0/1 from the System log, as XML (read-only query)', () => {
  assert.deepEqual(bootEventArgs(), ['qe', 'System', `/q:${BOOT_EVENT_QUERY}`, '/c:1', '/rd:true', '/f:xml']);
  assert.match(BOOT_EVENT_QUERY, /Microsoft-Windows-Kernel-Boot/);
  assert.match(BOOT_EVENT_QUERY, /EventID=27/);
  // Hibernate resumes (BootType 2) are excluded in the query itself, so /c:1 can't land on one and hide a Fast Startup.
  assert.match(BOOT_EVENT_QUERY, /Data\[@Name='BootType'\]=0 or Data\[@Name='BootType'\]=1/);
  assert.doesNotMatch(BOOT_EVENT_QUERY, /BootType'\]=2/);
});

test('readBootEventTime: a hibernate-resume event slipping through the query → null (uptime fallback)', async () => {
  const resume = XML.replace("<Data Name='BootType'>1</Data>", "<Data Name='BootType'>2</Data>");
  assert.equal(await readBootEventTime({ exec: async () => resume, platform: 'win32' }), null);
});

test('readBootEventTime: wevtutil.exe hidden, no shell, timed out; parsed result', async () => {
  const calls: { file: string; args: string[]; opts: Parameters<BootEventExec>[2] }[] = [];
  const exec: BootEventExec = async (file, args, opts) => (calls.push({ file, args, opts }), XML);
  const ac = new AbortController();
  assert.equal(await readBootEventTime({ exec, platform: 'win32', signal: ac.signal }), Date.parse('2026-12-18T04:10:23.984Z'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'wevtutil.exe');
  assert.deepEqual(calls[0].args, bootEventArgs());
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.timeout, BOOT_EVENT_TIMEOUT_MS);
  assert.equal(calls[0].opts.signal, ac.signal);
});

test('readBootEventTime: never rejects — failure, timeout, no event, aborted or not Windows → null', async () => {
  let calls = 0;
  const failing: BootEventExec = async () => {
    calls++;
    throw Object.assign(new Error('Command failed'), { code: 15007 });
  };
  assert.equal(await readBootEventTime({ exec: failing, platform: 'win32' }), null);
  assert.equal(await readBootEventTime({ exec: async () => '', platform: 'win32' }), null);
  const ac = new AbortController();
  ac.abort();
  assert.equal(await readBootEventTime({ exec: failing, platform: 'win32', signal: ac.signal }), null);
  assert.equal(await readBootEventTime({ exec: failing, platform: 'linux' }), null);
  assert.equal(calls, 1, 'aborted / non-Windows: wevtutil not even started');
});
