import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EventBus, type BusEvent } from '../shared/bus.ts';
import { defaultConfig } from '../shared/config.ts';
import { openStore } from '../shared/store.ts';
import type { Notification, Notifier, NotifyResult } from '../shared/types.ts';
import {
  BOOT_MATCH_TOLERANCE_MS,
  CORE_STATE_STORE,
  PC_ONLINE_RETRY_DELAYS_MS,
  PC_ONLINE_TOPIC,
  PcOnlineAnnouncer,
  bootEventOfThisUptime,
  bootIdentity,
  bootTimeMs,
  classifyResult,
  emptyCoreState,
  isSameBoot,
  pcOnlineNotification,
  resolveBootMs,
  type CoreStateFile,
  type PcOnlineOptions,
  type TimeoutTimers,
} from './pc-online.ts';
import { startServer } from './server.ts';
import { fakeClock, forbiddenFetch, tempDir, type FakeClock } from './test-helpers.ts';

const BOOT = Date.parse('2026-12-18T08:00:00.000Z');
const silentLog = { info() {}, warn() {}, debug() {} };

function recordingLog() {
  const lines: { level: string; msg: string }[] = [];
  const at = (level: string) => (a: unknown, b?: unknown) => lines.push({ level, msg: String(typeof a === 'string' ? a : b) });
  return { lines, log: { info: at('info'), warn: at('warn'), debug: at('debug') } };
}

function fakeTimeouts() {
  const pending: { fn: () => void; ms: number; cleared: boolean; fired: boolean }[] = [];
  const timers: TimeoutTimers = {
    setTimeout(fn, ms) {
      const h = { fn, ms, cleared: false, fired: false };
      pending.push(h);
      return h;
    },
    clearTimeout(h) {
      (h as { cleared: boolean }).cleared = true;
    },
  };
  /** Fires the newest live timer. */
  const fire = () => {
    const h = pending.findLast((p) => !p.cleared && !p.fired);
    if (!h) throw new Error('no pending timer');
    h.fired = true;
    h.fn();
  };
  return { timers, pending, fire };
}

/** A notifier answering from a script (last answer repeats); records every notification. */
function scriptedNotifier(answers: (NotifyResult | Error)[] = [{ sent: true }]) {
  const sent: Notification[] = [];
  let i = 0;
  const notifier: Notifier = {
    async notify(n) {
      sent.push(n);
      const a = answers[Math.min(i++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a;
    },
  };
  return { notifier, sent };
}

const flush = () => new Promise((r) => setImmediate(r));

/** Waits until `cond()` holds (the announcer runs on real promises and real file writes; retry timers are fake). */
async function until(cond: () => boolean, what: string) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (cond()) return;
    await flush();
  }
  assert.fail(`timed out waiting for: ${what}`);
}

interface Rig {
  dir: string;
  clock: FakeClock;
  bus: EventBus;
  events: BusEvent[];
  /** Seconds since boot, derived from the fake clock (so a later "restart" in the same boot is consistent). */
  uptime: () => number;
  bootAt: { ms: number };
  /** What the fake boot-event reader returns (null = no event / wevtutil failed). */
  bootEvent: { ms: number | null };
  make(over?: Partial<PcOnlineOptions>): PcOnlineAnnouncer;
  readState(): Promise<CoreStateFile>;
  cleanup(): Promise<void>;
}

async function rig(startOffsetMs = 45_000): Promise<Rig> {
  const tmp = await tempDir();
  const clock = fakeClock(BOOT + startOffsetMs);
  const bus = new EventBus();
  const events: BusEvent[] = [];
  bus.subscribe('*', (e) => events.push(e));
  const bootAt = { ms: BOOT };
  const bootEvent: { ms: number | null } = { ms: null };
  const uptime = () => (clock.now() - bootAt.ms) / 1000;
  const store = openStore<CoreStateFile>(tmp.dir, CORE_STATE_STORE, emptyCoreState);
  return {
    dir: tmp.dir,
    clock,
    bus,
    events,
    uptime,
    bootAt,
    bootEvent,
    make: (over = {}) =>
      new PcOnlineAnnouncer({
        store,
        notifier: scriptedNotifier().notifier,
        bus,
        hostname: 'LOQ-15IRX9',
        clock,
        uptimeSec: uptime,
        bootEventTimeMs: async () => bootEvent.ms,
        log: silentLog,
        timers: fakeTimeouts().timers,
        ...over,
      }),
    readState: async () => JSON.parse(await readFile(join(tmp.dir, `${CORE_STATE_STORE}.json`), 'utf8')) as CoreStateFile,
    cleanup: tmp.cleanup,
  };
}

// ---------- pure helpers ----------

test('bootTimeMs: now − uptime; unusable uptimes → null', () => {
  assert.equal(bootTimeMs(BOOT + 90_000, 90), BOOT);
  assert.equal(bootTimeMs(BOOT + 90_500, 90.5), BOOT);
  assert.equal(bootTimeMs(BOOT, 0), BOOT);
  assert.equal(bootTimeMs(BOOT, -1), null);
  assert.equal(bootTimeMs(BOOT, Number.NaN), null);
  assert.equal(bootTimeMs(BOOT, Number.POSITIVE_INFINITY), null);
  assert.equal(bootTimeMs(Number.NaN, 5), null);
});

test('resolveBootMs: the later of now − uptime and the newest boot event; a future or missing event is ignored', () => {
  const now = BOOT + 10 * 3_600_000;
  const uptime = (now - BOOT) / 1000;
  assert.equal(resolveBootMs(now, uptime, null), BOOT);
  assert.equal(resolveBootMs(now, uptime, BOOT + 1_000), BOOT + 1_000, 'full boot: event a moment after the kernel start');
  assert.equal(resolveBootMs(now, uptime, now - 30_000), now - 30_000, 'Fast Startup: uptime kept counting, the event is new');
  assert.equal(resolveBootMs(now, uptime, BOOT - 86_400_000), BOOT, 'event log rolled over: older event ignored');
  assert.equal(resolveBootMs(now, uptime, now + 60_000), BOOT, 'event in the future ignored');
  assert.equal(resolveBootMs(now, uptime, Number.NaN), BOOT);
  assert.equal(resolveBootMs(now, -1, now - 30_000), null, 'unusable uptime stays unusable');
});

/** A probe for a run that sees `uptimeMs` as now − uptime and the boot event `eventMs` (null = unreadable). */
const probe = (uptimeMs: number, eventMs: number | null = null) => ({ uptimeMs, eventMs });
const iso = (ms: number) => new Date(ms).toISOString();

test('bootEventOfThisUptime: an event of this uptime is kept; future, missing or older-than-this-boot events are not', () => {
  const now = BOOT + 10 * 3_600_000;
  assert.equal(bootEventOfThisUptime(now, BOOT, BOOT + 1_000.4), BOOT + 1_000);
  assert.equal(bootEventOfThisUptime(now, BOOT, now - 30_000), now - 30_000, 'Fast Startup');
  assert.equal(bootEventOfThisUptime(now, BOOT, BOOT - 500), BOOT - 500, 'jitter around the kernel start');
  assert.equal(bootEventOfThisUptime(now, BOOT, BOOT - 86_400_000), null, 'from an earlier boot');
  assert.equal(bootEventOfThisUptime(now, BOOT, now + 1), null);
  assert.equal(bootEventOfThisUptime(now, BOOT, null), null);
  assert.equal(bootEventOfThisUptime(now, BOOT, Number.NaN), null);
});

test('bootIdentity: bootAt is the later source; both sources are kept', () => {
  assert.deepEqual(bootIdentity(probe(BOOT)), { bootAt: iso(BOOT), uptimeBootAt: iso(BOOT), eventBootAt: null });
  assert.deepEqual(bootIdentity(probe(BOOT, BOOT + 5_000_000)), { bootAt: iso(BOOT + 5_000_000), uptimeBootAt: iso(BOOT), eventBootAt: iso(BOOT + 5_000_000) });
});

test('isSameBoot (older record without uptimeBootAt): matches within the tolerance; a later boot, a fast reboot or a bad record is a new boot', () => {
  const rec = { bootAt: new Date(BOOT).toISOString(), handledAt: new Date(BOOT + 50_000).toISOString(), sent: true };
  assert.equal(isSameBoot(rec, probe(BOOT)), true);
  assert.equal(isSameBoot(rec, probe(BOOT + 999)), true, 'uptime rounding jitter');
  assert.equal(isSameBoot(rec, probe(BOOT - 30_000)), true, 'clock corrected backwards a little');
  assert.equal(isSameBoot(rec, probe(BOOT + BOOT_MATCH_TOLERANCE_MS + 1)), false);
  assert.equal(isSameBoot(rec, probe(BOOT - BOOT_MATCH_TOLERANCE_MS - 1)), false);
  assert.equal(isSameBoot(rec, probe(BOOT + 86_400_000)), false, 'next day');
  // Rebooted right after the last announcement: the new boot time is within the tolerance but after handledAt.
  const quick = { ...rec, handledAt: new Date(BOOT + 20_000).toISOString() };
  assert.equal(isSameBoot(quick, probe(BOOT + 40_000)), false);
  for (const bad of [undefined, null, 'x', 42, [], {}, { bootAt: 'nope', handledAt: rec.handledAt }, { bootAt: rec.bootAt }, { bootAt: 5, handledAt: 6 }]) {
    assert.equal(isSameBoot(bad, probe(BOOT)), false, JSON.stringify(bad));
  }
});

test('isSameBoot: uptime boots must match; the events only count when both sides read one', () => {
  const t1 = BOOT; // last full boot (the uptime counts from here)
  const t2 = BOOT + 3 * 86_400_000; // Fast Startup power-on days later
  const handled = t2 + 50_000;
  const withEvent = { ...bootIdentity(probe(t1, t2)), handledAt: iso(handled), sent: true };
  const noEvent = { ...bootIdentity(probe(t1)), handledAt: iso(handled), sent: true };
  assert.equal(isSameBoot(withEvent, probe(t1 + 800, t2 + 300)), true, 'jitter');
  assert.equal(isSameBoot(withEvent, probe(t1)), true, 'event unreadable this run: judged by the uptime');
  assert.equal(isSameBoot(noEvent, probe(t1, t2)), true, 'event unreadable on the recorded run');
  assert.equal(isSameBoot(noEvent, probe(t1)), true);
  // A new Fast Startup power-on: same uptime, newer event.
  const t3 = t2 + 86_400_000;
  assert.equal(isSameBoot(withEvent, probe(t1, t3)), false);
  assert.equal(isSameBoot(noEvent, probe(t1, t3)), false, 'started after the record was written');
  // A full boot resets the uptime.
  assert.equal(isSameBoot(withEvent, probe(t3, t3 + 1_000)), false);
  assert.equal(isSameBoot(withEvent, probe(t3)), false);
  assert.equal(isSameBoot({ ...withEvent, uptimeBootAt: 'nope' }, probe(t1, t2)), false);
  assert.equal(isSameBoot({ ...withEvent, eventBootAt: 'nope' }, probe(t1, t2)), true, 'unreadable recorded event = unknown');
});

test('classifyResult: sent / muted / retry only for failures that never reached Bark / give up otherwise', () => {
  assert.equal(classifyResult({ sent: true }), 'sent');
  assert.equal(classifyResult({ sent: false, reason: 'disabled' }), 'muted');
  assert.equal(classifyResult({ sent: false, reason: 'muted_by_settings' }), 'muted');
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET']) {
    assert.equal(classifyResult({ sent: false, reason: `network_error: ${code}` }), 'retry', code);
  }
  assert.equal(classifyResult({ sent: false, reason: 'bark_http_503' }), 'retry');
  assert.equal(classifyResult({ sent: false, reason: 'bark_http_502: Bad Gateway' }), 'retry');
  assert.equal(classifyResult({ sent: false, reason: 'bark_http_429' }), 'retry');
  // May already have been delivered, or retrying can't help: no retry.
  for (const reason of ['network_error: timeout', 'network_error: UND_ERR_SOCKET', 'not_configured', 'invalid_bark_server', 'bark_http_400', 'bark_http_5000', 'bark_error: bad key', 'invalid_notification']) {
    assert.equal(classifyResult({ sent: false, reason }), 'give_up', reason);
  }
  assert.equal(classifyResult({ sent: false }), 'give_up');
});

test('pcOnlineNotification: exactly the blueprint payload', () => {
  assert.deepEqual(pcOnlineNotification('LOQ'), { category: 'pc_online', title: 'PC is on', body: 'LOQ is online', url: 'pcremote://pc' });
});

// ---------- announcer ----------

test('first start in a new boot: notifies once, publishes core.pc_online, records the boot', async () => {
  const r = await rig();
  const n = scriptedNotifier();
  try {
    const a = r.make({ notifier: n.notifier });
    const out = await a.start();
    assert.deepEqual(out, { status: 'notified', bootAt: new Date(BOOT).toISOString(), attempts: 1 });
    assert.deepEqual(n.sent, [{ category: 'pc_online', title: 'PC is on', body: 'LOQ-15IRX9 is online', url: 'pcremote://pc' }]);
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].topic, PC_ONLINE_TOPIC);
    assert.deepEqual(r.events[0].data, { hostname: 'LOQ-15IRX9', bootAt: new Date(BOOT).toISOString() });
    assert.deepEqual((await r.readState()).pcOnline, {
      bootAt: new Date(BOOT).toISOString(),
      uptimeBootAt: new Date(BOOT).toISOString(),
      eventBootAt: null,
      handledAt: new Date(BOOT + 45_000).toISOString(),
      sent: true,
    });
    assert.equal(a.start(), a.done, 'start() is run-once');
    await a.start();
    assert.equal(n.sent.length, 1);
  } finally {
    await r.cleanup();
  }
});

test('server restart in the same boot (even with uptime jitter): no notification, no event', async () => {
  const r = await rig();
  try {
    await r.make().start();
    r.events.length = 0;
    r.clock.advance(3 * 3_600_000); // three hours later the program restarts (crash, update…)
    const jittered = () => r.uptime() - 0.9;
    const n = scriptedNotifier();
    const out = await r.make({ notifier: n.notifier, uptimeSec: jittered }).start();
    assert.equal(out.status, 'already_notified');
    assert.equal(out.attempts, 0);
    assert.equal(n.sent.length, 0);
    assert.equal(r.events.length, 0);
  } finally {
    await r.cleanup();
  }
});

test('next Windows boot: notifies again and replaces the record', async () => {
  const r = await rig();
  try {
    await r.make().start();
    r.bootAt.ms = BOOT + 86_400_000;
    r.clock.set(r.bootAt.ms + 30_000);
    const n = scriptedNotifier();
    const out = await r.make({ notifier: n.notifier }).start();
    assert.equal(out.status, 'notified');
    assert.equal(n.sent.length, 1);
    assert.equal((await r.readState()).pcOnline?.bootAt, new Date(BOOT + 86_400_000).toISOString());
  } finally {
    await r.cleanup();
  }
});

test('fast reboot (new boot time within the tolerance of the old one) still notifies', async () => {
  const r = await rig(15_000); // announced 15 s after boot
  try {
    await r.make().start();
    r.bootAt.ms = BOOT + 35_000; // rebooted right away; the new boot is 35 s after the old one
    r.clock.set(r.bootAt.ms + 15_000);
    const n = scriptedNotifier();
    assert.equal((await r.make({ notifier: n.notifier }).start()).status, 'notified');
    assert.equal(n.sent.length, 1);
  } finally {
    await r.cleanup();
  }
});

test('other Core state in core.state is kept; a corrupt state file is treated as a new boot and replaced', async () => {
  const r = await rig();
  const file = join(r.dir, `${CORE_STATE_STORE}.json`);
  try {
    await writeFile(file, JSON.stringify({ somethingElse: { keep: true } }), 'utf8');
    await r.make().start();
    const state = await r.readState();
    assert.deepEqual(state.somethingElse, { keep: true });
    assert.equal(state.pcOnline?.sent, true);

    await writeFile(file, '{ not json', 'utf8');
    const { lines, log } = recordingLog();
    const n = scriptedNotifier();
    const out = await r.make({ notifier: n.notifier, log }).start();
    assert.equal(out.status, 'notified');
    assert.equal(n.sent.length, 1);
    assert.equal((await r.readState()).pcOnline?.bootAt, new Date(BOOT).toISOString());
    assert.ok(lines.some((l) => l.level === 'warn' && l.msg.includes('corrupt')));
    // …and the repaired file now prevents a repeat.
    assert.equal((await r.make().start()).status, 'already_notified');
  } finally {
    await r.cleanup();
  }
});

test('owner switched notifications / pc_online off: recorded, not retried, not repeated in this boot', async () => {
  for (const reason of ['disabled', 'muted_by_settings']) {
    const r = await rig();
    const t = fakeTimeouts();
    try {
      const n = scriptedNotifier([{ sent: false, reason }]);
      const out = await r.make({ notifier: n.notifier, timers: t.timers }).start();
      assert.deepEqual(out, { status: 'muted', bootAt: new Date(BOOT).toISOString(), attempts: 1, reason });
      assert.equal(t.pending.length, 0);
      assert.equal((await r.readState()).pcOnline?.sent, false);
      assert.equal(r.events.length, 1, 'the phone still gets core.pc_online over the WebSocket');
      const again = scriptedNotifier();
      assert.equal((await r.make({ notifier: again.notifier }).start()).status, 'already_notified');
      assert.equal(again.sent.length, 0);
    } finally {
      await r.cleanup();
    }
  }
});

test('not configured / Bark refused / network error: failed, no retry, push not recorded (a later start in this boot tries again)', async () => {
  for (const reason of ['not_configured', 'bark_error: bad key', 'network_error: timeout']) {
    const r = await rig();
    const t = fakeTimeouts();
    try {
      const n = scriptedNotifier([{ sent: false, reason }]);
      const out = await r.make({ notifier: n.notifier, timers: t.timers }).start();
      assert.equal(out.status, 'failed', reason);
      assert.equal(out.reason, reason);
      assert.equal(n.sent.length, 1);
      assert.equal(t.pending.length, 0, `${reason}: no retry`);
      const state = await r.readState();
      assert.equal(state.pcOnline, undefined);
      assert.equal(state.pcOnlinePublished?.bootAt, new Date(BOOT).toISOString());
      const later = scriptedNotifier();
      assert.equal((await r.make({ notifier: later.notifier }).start()).status, 'notified');
      assert.equal(later.sent.length, 1);
      assert.equal(r.events.filter((e) => e.topic === PC_ONLINE_TOPIC).length, 1, `${reason}: core.pc_online not repeated`);
    } finally {
      await r.cleanup();
    }
  }
});

test('network not ready at logon: retried on the schedule, published once, recorded when it finally goes through', async () => {
  const r = await rig();
  const t = fakeTimeouts();
  try {
    const n = scriptedNotifier([
      { sent: false, reason: 'network_error: ENOTFOUND' },
      { sent: false, reason: 'network_error: ECONNREFUSED' },
      { sent: false, reason: 'bark_http_503' },
      { sent: true },
    ]);
    const a = r.make({ notifier: n.notifier, timers: t.timers });
    const done = a.start();
    for (let i = 0; i < 3; i++) {
      await until(() => t.pending.length === i + 1, `retry timer ${i + 1}`);
      assert.equal(t.pending[i].ms, PC_ONLINE_RETRY_DELAYS_MS[i]);
      t.fire();
    }
    const out = await done;
    assert.deepEqual(out, { status: 'notified', bootAt: new Date(BOOT).toISOString(), attempts: 4 });
    assert.equal(n.sent.length, 4);
    assert.equal(r.events.filter((e) => e.topic === PC_ONLINE_TOPIC).length, 1);
    assert.equal((await r.readState()).pcOnline?.sent, true);
  } finally {
    await r.cleanup();
  }
});

test('retries used up: failed after 1 + retries attempts, nothing recorded', async () => {
  const r = await rig();
  const t = fakeTimeouts();
  try {
    const n = scriptedNotifier([{ sent: false, reason: 'network_error: ENETUNREACH' }]);
    const done = r.make({ notifier: n.notifier, timers: t.timers, retryDelaysMs: [10, 20] }).start();
    await until(() => t.pending.length === 1, 'first retry');
    t.fire();
    await until(() => t.pending.length === 2, 'second retry');
    assert.equal(t.pending[1].ms, 20);
    t.fire();
    const out = await done;
    assert.equal(out.status, 'failed');
    assert.equal(out.attempts, 3);
    assert.equal(n.sent.length, 3);
    assert.equal((await r.readState()).pcOnline, undefined);
  } finally {
    await r.cleanup();
  }
});

test('Fast Startup: "Shut down" + power on keeps the uptime counting, but the new boot event still gets a "PC is on"', async () => {
  const r = await rig();
  try {
    r.bootEvent.ms = BOOT + 1_000;
    assert.equal((await r.make().start()).bootAt, new Date(BOOT + 1_000).toISOString());
    r.events.length = 0;
    // Ten hours later: shut down with Fast Startup, powered on again. os.uptime() still counts from BOOT.
    r.clock.advance(10 * 3_600_000);
    r.bootEvent.ms = r.clock.now() - 30_000;
    const n = scriptedNotifier();
    const out = await r.make({ notifier: n.notifier }).start();
    assert.equal(out.status, 'notified');
    assert.equal(out.bootAt, new Date(r.bootEvent.ms).toISOString());
    assert.equal(n.sent.length, 1);
    assert.equal(r.events.length, 1);
    // A crash restart inside that same power-on is still the same boot.
    r.clock.advance(600_000);
    const again = scriptedNotifier();
    assert.equal((await r.make({ notifier: again.notifier }).start()).status, 'already_notified');
    assert.equal(again.sent.length, 0);
  } finally {
    await r.cleanup();
  }
});

test('Fast Startup power-on: the boot-event read failing on some restarts never repeats "PC is on" or core.pc_online', async () => {
  const r = await rig();
  try {
    // The uptime counts from BOOT (last full boot, days ago); this power-on is a Fast Startup boot at T2.
    r.clock.advance(3 * 86_400_000);
    const t2 = r.clock.now() - 40_000;
    r.bootEvent.ms = t2;
    const pushes = () => r.events.filter((e) => e.topic === PC_ONLINE_TOPIC).length;
    const first = scriptedNotifier();
    const out1 = await r.make({ notifier: first.notifier }).start();
    assert.equal(out1.status, 'notified');
    assert.equal(out1.bootAt, new Date(t2).toISOString());
    assert.equal(first.sent.length, 1);
    assert.equal(pushes(), 1);
    const state = await r.readState();
    assert.equal(state.pcOnline?.uptimeBootAt, new Date(BOOT).toISOString());
    assert.equal(state.pcOnline?.eventBootAt, new Date(t2).toISOString());
    assert.equal(state.pcOnlinePublished?.eventBootAt, new Date(t2).toISOString());

    // Crash restart under load: wevtutil fails / times out. Same uptime → same boot.
    r.clock.advance(600_000);
    r.bootEvent.ms = null;
    const second = scriptedNotifier();
    assert.equal((await r.make({ notifier: second.notifier }).start()).status, 'already_notified');
    assert.equal(second.sent.length, 0);
    assert.equal(pushes(), 1);

    // Next restart: the event read works again.
    r.clock.advance(600_000);
    r.bootEvent.ms = t2;
    const third = scriptedNotifier();
    assert.equal((await r.make({ notifier: third.notifier }).start()).status, 'already_notified');
    assert.equal(third.sent.length, 0);
    assert.equal(pushes(), 1);
  } finally {
    await r.cleanup();
  }
});

test('Fast Startup power-on: push failed on a run with the event, retried by a run without it, then a run with it again: once each', async () => {
  const r = await rig();
  try {
    r.clock.advance(3 * 86_400_000);
    const t2 = r.clock.now() - 40_000;
    const pushes = () => r.events.filter((e) => e.topic === PC_ONLINE_TOPIC).length;
    r.bootEvent.ms = t2;
    assert.equal((await r.make({ notifier: scriptedNotifier([{ sent: false, reason: 'not_configured' }]).notifier }).start()).status, 'failed');
    r.clock.advance(60_000);
    r.bootEvent.ms = null;
    const n = scriptedNotifier();
    assert.equal((await r.make({ notifier: n.notifier }).start()).status, 'notified');
    assert.equal(n.sent.length, 1);
    r.clock.advance(60_000);
    r.bootEvent.ms = t2;
    assert.equal((await r.make().start()).status, 'already_notified');
    assert.equal(pushes(), 1);
  } finally {
    await r.cleanup();
  }
});

test('a boot-event reader that fails or rejects falls back to the uptime', async () => {
  const r = await rig();
  try {
    const n = scriptedNotifier();
    const out = await r.make({ notifier: n.notifier, bootEventTimeMs: () => Promise.reject(new Error('wevtutil gone')) }).start();
    assert.equal(out.status, 'notified');
    assert.equal(out.bootAt, new Date(BOOT).toISOString());
  } finally {
    await r.cleanup();
  }
});

test('core.pc_online once per boot even when the push keeps failing across restarts', async () => {
  const r = await rig();
  try {
    for (let i = 0; i < 3; i++) {
      const n = scriptedNotifier([{ sent: false, reason: 'not_configured' }]);
      assert.equal((await r.make({ notifier: n.notifier }).start()).status, 'failed');
      assert.equal(n.sent.length, 1, 'the push is still tried on every start');
      r.clock.advance(60_000);
    }
    assert.equal(r.events.filter((e) => e.topic === PC_ONLINE_TOPIC).length, 1);
    // Next boot: published again.
    r.bootAt.ms = BOOT + 86_400_000;
    r.clock.set(r.bootAt.ms + 30_000);
    await r.make().start();
    assert.equal(r.events.filter((e) => e.topic === PC_ONLINE_TOPIC).length, 2);
  } finally {
    await r.cleanup();
  }
});

test('stop() during the boot-event read aborts it: nothing sent or published', async () => {
  const r = await rig();
  try {
    let signal!: AbortSignal;
    const bootEventTimeMs = (s: AbortSignal) => {
      signal = s;
      return new Promise<number | null>((res) => s.addEventListener('abort', () => res(null)));
    };
    const n = scriptedNotifier();
    const a = r.make({ notifier: n.notifier, bootEventTimeMs, stopGraceMs: 5_000 });
    const done = a.start();
    await until(() => signal !== undefined, 'boot event read started');
    await a.stop();
    assert.equal(signal.aborted, true);
    assert.equal((await done).status, 'stopped');
    assert.equal(n.sent.length, 0);
    assert.equal(r.events.length, 0);
  } finally {
    await r.cleanup();
  }
});

test('stop() while waiting to retry: timer cleared, no further push, outcome stopped', async () => {
  const r = await rig();
  const t = fakeTimeouts();
  try {
    const n = scriptedNotifier([{ sent: false, reason: 'network_error: EAI_AGAIN' }]);
    const a = r.make({ notifier: n.notifier, timers: t.timers });
    const done = a.start();
    await until(() => t.pending.length === 1, 'retry timer');
    await a.stop();
    assert.equal(t.pending[0].cleared, true);
    const out = await done;
    assert.equal(out.status, 'stopped');
    assert.equal(n.sent.length, 1);
    assert.equal(a.stopped, true);
    assert.equal(a.stop(), a.stop(), 'idempotent');
  } finally {
    await r.cleanup();
  }
});

test('stop() before start(): nothing is sent or published', async () => {
  const r = await rig();
  try {
    const n = scriptedNotifier();
    const a = r.make({ notifier: n.notifier });
    await a.stop();
    assert.equal((await a.start()).status, 'stopped');
    assert.equal(n.sent.length, 0);
    assert.equal(r.events.length, 0);
  } finally {
    await r.cleanup();
  }
});

test('stop() while a push is in flight: waits for it and still records a delivered push', async () => {
  const r = await rig();
  try {
    let release!: (v: NotifyResult) => void;
    const notifier: Notifier = { notify: () => new Promise<NotifyResult>((res) => (release = res)) };
    const a = r.make({ notifier, stopGraceMs: 5_000 });
    const done = a.start();
    await until(() => typeof release === 'function', 'push in flight');
    const stopping = a.stop();
    release({ sent: true });
    await stopping;
    // Read before awaiting `done`: main.ts exits right after stop() resolves, so the record must already be on disk.
    assert.equal((await r.readState()).pcOnline?.sent, true, 'no repeat on the next start');
    assert.equal((await done).status, 'notified');
  } finally {
    await r.cleanup();
  }
});

test('stop() does not hang on a push that never answers (grace period), and a stopped run does not retry', async () => {
  const r = await rig();
  const t = fakeTimeouts();
  try {
    let release!: (v: NotifyResult) => void;
    const notifier: Notifier = { notify: () => new Promise<NotifyResult>((res) => (release = res)) };
    const a = r.make({ notifier, stopGraceMs: 20, timers: t.timers });
    const done = a.start();
    await until(() => typeof release === 'function', 'push in flight');
    const began = Date.now();
    await a.stop();
    assert.ok(Date.now() - began < 2_000);
    release({ sent: false, reason: 'network_error: ECONNREFUSED' });
    assert.equal((await done).status, 'stopped');
    assert.equal(t.pending.length, 0);
  } finally {
    await r.cleanup();
  }
});

test('a notifier that breaks its never-throw contract cannot crash the announcer', async () => {
  const r = await rig();
  try {
    const n = scriptedNotifier([new Error('boom')]);
    const out = await r.make({ notifier: n.notifier }).start();
    assert.deepEqual(out, { status: 'failed', bootAt: new Date(BOOT).toISOString(), attempts: 1, reason: 'boom' });
    const weird: Notifier = { notify: async () => undefined as unknown as NotifyResult };
    assert.equal((await r.make({ notifier: weird }).start()).reason, 'invalid_notifier_result');
  } finally {
    await r.cleanup();
  }
});

test('uptime unavailable or nonsense: nothing sent or published (no spam on every restart)', async () => {
  const r = await rig();
  try {
    for (const uptimeSec of [() => Number.NaN, () => -5, () => { throw new Error('no uptime'); }]) {
      const n = scriptedNotifier();
      const out = await r.make({ notifier: n.notifier, uptimeSec }).start();
      assert.deepEqual(out, { status: 'failed', bootAt: null, attempts: 0, reason: 'uptime_unavailable' });
      assert.equal(n.sent.length, 0);
    }
    assert.equal(r.events.length, 0);
  } finally {
    await r.cleanup();
  }
});

test('state that cannot be saved: the push still counts, the failure is logged, never thrown', async () => {
  const r = await rig();
  try {
    const { lines, log } = recordingLog();
    const store = {
      read: async () => ({}),
      update: async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      },
      write: async () => {
        throw new Error('should not be called for a non-corrupt store');
      },
    };
    const n = scriptedNotifier();
    const out = await r.make({ store, notifier: n.notifier, log }).start();
    assert.equal(out.status, 'notified');
    assert.ok(lines.some((l) => l.level === 'warn' && l.msg.includes('may repeat')));
  } finally {
    await r.cleanup();
  }
});

test('an unreadable state store (not ENOENT) is treated as a new boot rather than blocking the notice', async () => {
  const r = await rig();
  try {
    const writes: CoreStateFile[] = [];
    const store = {
      read: async (): Promise<CoreStateFile> => {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      },
      update: async (fn: (c: CoreStateFile) => CoreStateFile) => {
        const v = fn({});
        writes.push(v);
        return v;
      },
      write: async () => {},
    };
    const n = scriptedNotifier();
    assert.equal((await r.make({ store, notifier: n.notifier }).start()).status, 'notified');
    assert.equal(writes.length, 2, 'published, then pushed');
    assert.equal(writes[1].pcOnline?.sent, true);
  } finally {
    await r.cleanup();
  }
});

test('the notice carries nothing but the hostname and boot time (no tokens, keys or addresses)', async () => {
  const r = await rig();
  try {
    const n = scriptedNotifier();
    await r.make({ notifier: n.notifier }).start();
    assert.deepEqual(Object.keys(n.sent[0]).sort(), ['body', 'category', 'title', 'url']);
    assert.deepEqual(Object.keys(r.events[0].data as object).sort(), ['bootAt', 'hostname']);
    const state = await r.readState();
    assert.deepEqual(Object.keys(state.pcOnline ?? {}).sort(), ['bootAt', 'eventBootAt', 'handledAt', 'sent', 'uptimeBootAt']);
  } finally {
    await r.cleanup();
  }
});

// ---------- startServer integration (real 127.0.0.1 listener on port 0, everything else mocked) ----------

async function serve(dataDir: string, clock: FakeClock, uptimeSec: () => number, extra: Partial<Parameters<typeof startServer>[0]> = {}) {
  const sent: Notification[] = [];
  const s = await startServer({
    config: { ...defaultConfig(dataDir), port: 0 },
    modules: [],
    fetch: forbiddenFetch,
    heartbeatMs: 0,
    hostname: 'test-pc',
    clock,
    notifier: { notify: async (n) => (sent.push(n), { sent: true }) },
    tailscale: async () => ({ ip: null }),
    tailscaleRecheckMs: 0,
    uptimeSec,
    bootEventTimeMs: async () => null,
    ...extra,
  });
  const events: BusEvent[] = [];
  s.app.core.bus.subscribe(PC_ONLINE_TOPIC, (e) => events.push(e));
  return { s, sent, events };
}

test('startServer: "PC is on" after listening, once per boot across restarts; next boot → again', async () => {
  const tmp = await tempDir();
  const clock = fakeClock(BOOT + 40_000);
  let boot = BOOT;
  const uptime = () => (clock.now() - boot) / 1000;
  try {
    const first = await serve(tmp.dir, clock, uptime);
    try {
      assert.equal((await first.s.pcOnline.done)?.status, 'notified');
      assert.deepEqual(first.sent, [{ category: 'pc_online', title: 'PC is on', body: 'test-pc is online', url: 'pcremote://pc' }]);
      assert.equal(first.s.listening.addresses.length, 1, 'already listening when it was sent');
    } finally {
      await first.s.stop();
    }
    assert.equal(first.s.pcOnline.stopped, true);

    clock.advance(600_000);
    const restart = await serve(tmp.dir, clock, uptime);
    try {
      assert.equal((await restart.s.pcOnline.done)?.status, 'already_notified');
      assert.equal(restart.sent.length, 0);
    } finally {
      await restart.s.stop();
    }

    boot = BOOT + 86_400_000;
    clock.set(boot + 60_000);
    const nextBoot = await serve(tmp.dir, clock, uptime);
    try {
      assert.equal((await nextBoot.s.pcOnline.done)?.status, 'notified');
      assert.equal(nextBoot.sent.length, 1);
    } finally {
      await nextBoot.s.stop();
    }
  } finally {
    await tmp.cleanup();
  }
});

test('startServer: core.pc_online reaches the bus (and so the phones over /ws)', async () => {
  const tmp = await tempDir();
  const clock = fakeClock(BOOT + 40_000);
  const seen: BusEvent[] = [];
  const bus = new EventBus();
  bus.subscribe(PC_ONLINE_TOPIC, (e) => seen.push(e));
  try {
    const { s } = await serve(tmp.dir, clock, () => 40, { bus });
    try {
      await s.pcOnline.done;
      assert.equal(seen.length, 1);
      assert.deepEqual(seen[0].data, { hostname: 'test-pc', bootAt: new Date(BOOT).toISOString() });
    } finally {
      await s.stop();
    }
  } finally {
    await tmp.cleanup();
  }
});

test('startServer: announcePcOnline:false sends nothing; app.close() alone stops a pending retry', async () => {
  const tmp = await tempDir();
  const clock = fakeClock(BOOT + 40_000);
  try {
    const off = await serve(tmp.dir, clock, () => 40, { announcePcOnline: false });
    assert.equal(off.s.pcOnline.done, null);
    await off.s.stop();
    assert.equal(off.sent.length, 0);

    const t = fakeTimeouts();
    let calls = 0;
    const s = await startServer({
      config: { ...defaultConfig(tmp.dir), port: 0 },
      modules: [],
      fetch: forbiddenFetch,
      heartbeatMs: 0,
      clock,
      notifier: { notify: async () => (calls++, { sent: false, reason: 'network_error: ENOTFOUND' }) },
      tailscale: async () => ({ ip: null }),
      tailscaleRecheckMs: 0,
      uptimeSec: () => 40,
      bootEventTimeMs: async () => null,
      pcOnlineTimers: t.timers,
    });
    await until(() => t.pending.length === 1, 'retry armed');
    await s.listening.close();
    assert.equal(s.pcOnline.stopped, true);
    assert.equal(t.pending[0].cleared, true);
    assert.equal((await s.pcOnline.done)?.status, 'stopped');
    assert.equal(calls, 1);
  } finally {
    await tmp.cleanup();
  }
});

test('startServer with the real Bark notifier and no Bark configured: no network, push not recorded', async () => {
  const tmp = await tempDir();
  try {
    const s = await startServer({
      config: { ...defaultConfig(tmp.dir), port: 0 },
      modules: [],
      fetch: forbiddenFetch,
      heartbeatMs: 0,
      clock: fakeClock(BOOT + 40_000),
      tailscale: async () => ({ ip: null }),
      tailscaleRecheckMs: 0,
      uptimeSec: () => 40,
      bootEventTimeMs: async () => null,
    });
    try {
      const out = await s.pcOnline.done;
      assert.equal(out?.status, 'failed');
      assert.equal(out?.reason, 'not_configured');
    } finally {
      await s.stop();
    }
    const state = JSON.parse(await readFile(join(tmp.dir, `${CORE_STATE_STORE}.json`), 'utf8')) as CoreStateFile;
    assert.equal(state.pcOnline, undefined);
    assert.equal(state.pcOnlinePublished?.bootAt, new Date(BOOT).toISOString());
  } finally {
    await tmp.cleanup();
  }
});
