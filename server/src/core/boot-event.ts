import { execFile } from 'node:child_process';

/**
 * When did Windows last start? `now − os.uptime()` misses Fast Startup: "Shut down" then power on resumes the
 * hibernated kernel, so the uptime (and LastBootUpTime) keep counting from the last full boot. The kernel logs
 * Microsoft-Windows-Kernel-Boot event 27 ("The boot type was …") on every start, with BootType 0 = full boot,
 * 1 = Fast Startup (hybrid) boot, 2 = resume from hibernation. Only 0 and 1 are Windows boots: across a hibernate and
 * resume the PC program keeps running, so a resume must not count as a new boot (a later restart in that session
 * would otherwise announce "PC is on" late). The newest 0/1 event marks the start of this power-on. Read-only.
 */
export const BOOT_EVENT_QUERY =
  "*[System[Provider[@Name='Microsoft-Windows-Kernel-Boot'] and (EventID=27)] and EventData[Data[@Name='BootType']=0 or Data[@Name='BootType']=1]]";
/** BootType values that are a Windows boot (full, Fast Startup). */
const BOOT_TYPES = new Set(['0', '1']);
export const BOOT_EVENT_TIMEOUT_MS = 5_000;

/** `wevtutil qe System` for the newest Kernel-Boot 27 boot event (BootType 0/1), as XML (locale-neutral). */
export function bootEventArgs(): string[] {
  return ['qe', 'System', `/q:${BOOT_EVENT_QUERY}`, '/c:1', '/rd:true', '/f:xml'];
}

/**
 * The event's `<TimeCreated SystemTime='…Z'/>` in ms since the epoch, or null. Also null when the event says it is not
 * a boot (BootType other than 0/1, e.g. 2 = hibernate resume); the query already filters those out, this is a backstop.
 */
export function parseBootEventTime(xml: string): number | null {
  const type = /<Data\s+Name=['"]BootType['"]\s*>\s*([^<\s]*)\s*<\/Data>/.exec(xml);
  if (type && !BOOT_TYPES.has(type[1])) return null;
  const m = /<TimeCreated\s+SystemTime=['"](\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?Z['"]/.exec(xml);
  if (!m) return null;
  const ms = Date.parse(`${m[1]}${(m[2] ?? '').slice(0, 4)}Z`);
  return Number.isFinite(ms) ? ms : null;
}

export type BootEventExec = (
  file: string,
  args: string[],
  opts: { timeout: number; windowsHide: true; maxBuffer: number; signal?: AbortSignal },
) => Promise<string>;

const realExec: BootEventExec = (file, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { ...opts, encoding: 'utf8', shell: false, killSignal: 'SIGKILL' }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });

export interface ReadBootEventOptions {
  /** Aborting kills wevtutil (used by the announcer's stop()). */
  signal?: AbortSignal;
  exec?: BootEventExec;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

/** Time of the newest Kernel-Boot 27 boot event (full or Fast Startup), or null (not Windows, no event, wevtutil failed / timed out / aborted). Never rejects. */
export async function readBootEventTime(opts: ReadBootEventOptions = {}): Promise<number | null> {
  if ((opts.platform ?? process.platform) !== 'win32') return null;
  if (opts.signal?.aborted) return null;
  try {
    const out = await (opts.exec ?? realExec)('wevtutil.exe', bootEventArgs(), {
      timeout: opts.timeoutMs ?? BOOT_EVENT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 64 * 1024,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    return parseBootEventTime(out);
  } catch {
    return null;
  }
}
