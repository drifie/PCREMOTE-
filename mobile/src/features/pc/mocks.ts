/**
 * pc section — mock handlers for /api/pc/* (mock mode + tests). Sample data matches the approved design
 * (v2-01-core-trio-b.jpg PC screen): LAPTOP · up 3h 12m, CPU 23% · GPU 41% · RAM 9.8 GB · 312 GB free,
 * Lock · Server · Backup · VS Code, clipboard "git push origin main". Shapes mirror server/src/modules/pc.
 */
import { ApiError } from '@/shared/api';
import { getMockEvents } from '@/core/connection/mock-events';
import type { MockHandlers } from '@/shared/mock';
import type { ClipboardText, PcAction, PcStatus, RunActionResult } from './types';
import { POWER_PASSWORD } from './powerPassword';

/** Mock mode: publish what the PC publishes for this write (nobody listens to this source in unit tests). */
const publish = (topic: string, data: unknown) => getMockEvents().emit(topic, data);

const GIB = 1024 ** 3;

export function mockStatus(at: Date = new Date()): PcStatus {
  return {
    hostname: 'LAPTOP',
    os: 'Windows 11 Pro 24H2',
    uptimeSec: 3 * 3600 + 12 * 60 + 9,
    cpu: { model: 'AMD Ryzen 7 7840HS', cores: 16, usagePercent: 23.4 },
    memory: { totalBytes: 32 * GIB, usedBytes: 9.8 * GIB },
    disks: [
      { mount: 'C:\\', totalBytes: 953 * GIB, freeBytes: 312.2 * GIB },
      { mount: 'D:\\', totalBytes: 1863 * GIB, freeBytes: 1204 * GIB },
    ],
    gpu: { name: 'NVIDIA GeForce RTX 4050 Laptop GPU', utilPercent: 41, memUsedMB: 2310, memTotalMB: 6141, tempC: 54 },
    battery: { percent: 86, charging: false, pluggedIn: true },
    at: at.toISOString(),
  };
}

/** Server order: config.json entries first, the built-in lock last (the app puts Lock first). */
export const MOCK_ACTIONS: PcAction[] = [
  { id: 'server', name: 'Server', confirm: false, background: true, builtIn: false, requiresPassword: false },
  { id: 'backup', name: 'Backup', confirm: true, background: false, builtIn: false, requiresPassword: false },
  { id: 'vscode', name: 'VS Code', confirm: false, background: true, builtIn: false, requiresPassword: false },
  { id: 'sleep', name: 'Sleep', confirm: true, background: false, builtIn: false, requiresPassword: false },
  { id: 'lock', name: 'Lock PC', confirm: true, background: false, builtIn: true, requiresPassword: false },
  { id: 'restart', name: 'Restart PC', confirm: true, background: false, builtIn: true, requiresPassword: true },
  { id: 'shutdown', name: 'Shutdown PC', confirm: true, background: false, builtIn: true, requiresPassword: true },
];

const BACKUP_OUTPUT = [
  'Backing up D:\\Projects → E:\\Backups\\2026-12-18',
  '  portfolio-site   412 files',
  '  invoice-tool     238 files',
  '  pc-remote        1,091 files',
  '  notes-app        97 files',
  'Done: 1,838 files, 148 MB in 4.2 s',
].join('\n');

let clipboard: ClipboardText = { text: 'git push origin main', truncated: false };
let nextPid = 18_240;

/** Reset mutable mock state (tests). */
export function resetPcMocks(): void {
  clipboard = { text: 'git push origin main', truncated: false };
  nextPid = 18_240;
}

export const pcMocks: MockHandlers = {
  'GET /api/pc/status': () => mockStatus(),
  'GET /api/pc/actions': () => ({ items: MOCK_ACTIONS, nextCursor: null }),
  'POST /api/pc/actions/:id/run': ({ params, body }): RunActionResult => {
    const action = MOCK_ACTIONS.find((a) => a.id === params.id);
    if (!action) throw new ApiError(404, 'not_found', 'Action not found');
    if (action.requiresPassword) {
      const password = (body as { password?: unknown } | null | undefined)?.password;
      if (password !== POWER_PASSWORD) throw new ApiError(403, 'bad_password', 'Incorrect password');
    }
    if (action.background) {
      const pid = nextPid++;
      publish('pc.action.started', { actionId: action.id, name: action.name, pid, background: true });
      return { actionId: action.id, started: true, pid };
    }
    const stdout = action.id === 'backup' ? BACKUP_OUTPUT : '';
    const durationMs = action.id === 'backup' ? 4210 : 140;
    publish('pc.action.finished', { actionId: action.id, name: action.name, background: false, exitCode: 0, durationMs, timedOut: false });
    return { actionId: action.id, exitCode: 0, stdout, stderr: '', durationMs, timedOut: false, truncated: false };
  },
  'GET /api/pc/clipboard': () => ({ ...clipboard }),
  'POST /api/pc/input': ({ body }): { ok: true } => {
    const b = body as { type?: unknown } | null | undefined;
    const known = ['click', 'move', 'drag', 'scroll', 'key', 'keys', 'type'];
    if (!b || typeof b.type !== 'string' || !known.includes(b.type)) {
      throw new ApiError(400, 'invalid_request', 'Invalid input event');
    }
    return { ok: true };
  },
  'PUT /api/pc/clipboard': ({ body }) => {
    const text = (body as { text?: unknown } | null)?.text;
    if (typeof text !== 'string') throw new ApiError(400, 'invalid_request', 'body must have required property text');
    clipboard = { text, truncated: false };
    publish('pc.clipboard.changed', { source: 'phone', length: text.length });
    return { ok: true, length: text.length };
  },
};
