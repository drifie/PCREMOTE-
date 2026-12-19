import { samplePermissions, sampleSessions } from '../mocks';
import type { PendingPermission, SessionSummary } from '../types';
import {
  applyFilter,
  askPhrase,
  flatten,
  mergeFirstSessionsPage,
  messagePreview,
  needsYou,
  patchMessage,
  patchStatus,
  permissionsBySession,
  rowStatus,
  rowSummary,
  runningCount,
  statusWord,
  upsertStarted,
  type SessionPages,
} from './model';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const sessions = sampleSessions(NOW);
const perms = permissionsBySession(samplePermissions(NOW));

function pages(...lists: SessionSummary[][]): SessionPages {
  return { pages: lists.map((items, i) => ({ items, nextCursor: i < lists.length - 1 ? String(i + 1) : null })), pageParams: lists.map((_, i) => (i ? String(i) : null)) };
}

function perm(over: Partial<PendingPermission>): PendingPermission {
  return { ...samplePermissions(NOW)[0], ...over };
}

describe('filters', () => {
  test('All keeps everything, Active = running / needs you, Needs you = waiting or a pending question', () => {
    expect(applyFilter(sessions, 'all', perms)).toHaveLength(sessions.length);
    expect(applyFilter(sessions, 'active', perms).map((s) => s.project)).toEqual(['portfolio-site', 'invoice-tool']);
    expect(applyFilter(sessions, 'needs', perms).map((s) => s.project)).toEqual(['invoice-tool']);
  });

  test('a pending permission counts as "needs you" even before the status event arrives', () => {
    const idle = { ...sessions[2], status: 'idle' as const };
    const map = permissionsBySession([perm({ sessionId: idle.id })]);
    expect(needsYou(idle, map)).toBe(true);
    expect(rowStatus(idle, map.get(idle.id))).toBe('waiting_approval');
    expect(rowStatus(idle, undefined)).toBe('idle');
  });

  test('permissionsBySession keeps the oldest question per session', () => {
    const map = permissionsBySession([perm({ id: 'a', sessionId: 'x' }), perm({ id: 'b', sessionId: 'x' })]);
    expect(map.get('x')?.id).toBe('a');
    expect(permissionsBySession(undefined).size).toBe(0);
  });

  test('runningCount counts sessions Claude is working on (not ones waiting for you)', () => {
    expect(runningCount(sessions)).toBe(1);
    expect(runningCount([])).toBe(0);
  });
});

describe('row text', () => {
  test('design wording for each tool', () => {
    expect(askPhrase(perm({ toolName: 'Bash', toolInput: 'npm test' }))).toBe('wants to run npm test');
    expect(askPhrase(perm({ toolName: 'Edit', toolInput: 'D:\\Projects\\invoice-tool\\src\\invoice.ts' }))).toBe('wants to edit invoice.ts');
    expect(askPhrase(perm({ toolName: 'Write', toolInput: 'src/a/b.md' }))).toBe('wants to edit b.md');
    expect(askPhrase(perm({ toolName: 'Read', toolInput: 'C:\\secrets.txt' }))).toBe('wants to read secrets.txt');
    expect(askPhrase(perm({ toolName: 'WebFetch', toolInput: '' }))).toBe('wants to use WebFetch');
  });

  test('summary: needs you first, then the last message; fallbacks for empty sessions', () => {
    const invoice = sessions.find((s) => s.project === 'invoice-tool')!;
    expect(rowSummary(invoice, perms.get(invoice.id))).toBe('Needs you – wants to run npm test');
    expect(rowSummary(invoice, undefined)).toBe('Needs you – waiting for approval');
    expect(rowSummary(sessions[0], undefined)).toBe('Updating the contact form validation');
    const blank = { ...sessions[0], lastMessage: '', title: '' };
    expect(rowSummary(blank, undefined)).toBe('Working…');
    expect(rowSummary({ ...blank, status: 'error' }, undefined)).toBe('Stopped with an error');
    expect(rowSummary({ ...blank, status: 'stopped' }, undefined)).toBe('Stopped');
    expect(rowSummary({ ...blank, status: 'idle' }, undefined)).toBe('No messages yet');
    expect(rowSummary({ ...blank, status: 'idle', title: 'Fix\n  the   tests' }, undefined)).toBe('Fix the tests');
    // a photo-only message from the phone ("[Image]" on the PC) reads as words
    expect(rowSummary({ ...blank, status: 'idle', lastMessage: '[Image]' }, undefined)).toBe('Sent a photo');
    expect(rowSummary({ ...blank, status: 'running', lastMessage: '[3 images]' }, undefined)).toBe('Sent 3 photos');
  });

  test('status words for VoiceOver', () => {
    expect(statusWord('waiting_approval')).toBe('Needs you');
    expect(statusWord('running')).toBe('Running');
    expect(statusWord('done')).toBe('Done');
  });
});

describe('cache patches', () => {
  const [a, b, c] = sessions;

  test('flatten de-duplicates rows across pages', () => {
    expect(flatten(pages([a, b], [b, c])).map((s) => s.id)).toEqual([a.id, b.id, c.id]);
    expect(flatten(undefined)).toEqual([]);
  });

  test('started: new row on top (and an existing copy removed)', () => {
    const started = { ...c, status: 'running' as const, updatedAt: new Date(NOW + 1000).toISOString() };
    const next = upsertStarted(pages([a, b], [c]), started)!;
    expect(flatten(next).map((s) => s.id)).toEqual([c.id, a.id, b.id]);
    expect(next.pages[1].items).toEqual([]);
    expect(upsertStarted(undefined, started)).toBeNull();
  });

  test('status: newer → patched and moved to the top; older → patched in place; unknown → null', () => {
    const later = new Date(NOW + 5000).toISOString();
    const moved = patchStatus(pages([a, b, c]), c.id, 'running', later)!;
    expect(flatten(moved).map((s) => [s.id, s.status])).toEqual([
      [c.id, 'running'],
      [a.id, a.status],
      [b.id, b.status],
    ]);
    const inPlace = patchStatus(pages([a, b, c]), b.id, 'done', '2000-01-01T00:00:00Z')!;
    expect(flatten(inPlace).map((s) => s.id)).toEqual([a.id, b.id, c.id]);
    expect(flatten(inPlace)[1].status).toBe('done');
    expect(patchStatus(pages([a]), 'nope', 'done', later)).toBeNull();
    expect(patchStatus(undefined, a.id, 'done', later)).toBeNull();
  });

  test('message: preview updated from user/assistant text only', () => {
    const at = new Date(NOW + 9000).toISOString();
    const next = patchMessage(pages([a, b]), b.id, { id: 'm', role: 'assistant', text: 'Rounding  fixed\nand tested', at })!;
    expect(flatten(next)[0]).toMatchObject({ id: b.id, lastMessage: 'Rounding fixed and tested', updatedAt: at });
    const tool = patchMessage(pages([a, b]), b.id, { id: 't', role: 'tool', text: 'npm test', at })!;
    expect(flatten(tool)[0]).toMatchObject({ id: b.id, lastMessage: b.lastMessage });
    expect(patchMessage(pages([a]), 'zzz', { id: 'm', role: 'user', text: 'x', at })).toBeNull();
  });

  test('messagePreview trims to 200 characters', () => {
    const long = messagePreview({ id: 'x', role: 'user', text: 'a'.repeat(300), at: '' })!;
    expect(long).toHaveLength(200);
    expect(long.endsWith('…')).toBe(true);
    expect(messagePreview({ id: 'x', role: 'system', text: 'hi', at: '' })).toBeNull();
    expect(messagePreview({ id: 'x', role: 'user', text: '   ', at: '' })).toBeNull();
  });
});

describe('first-page merge after a reconnect (Sessions scrolled several pages deep)', () => {
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const row = (id: string, min: number): SessionSummary => ({ ...sessions[0], id, updatedAt: at(min) });
  // Old: page 1 = a(1) b(2) c(3) · page 2 = d(4) e(5).
  const old = pages([row('a', 1), row('b', 2), row('c', 3)], [row('d', 4), row('e', 5)]);

  test('keeps the deeper pages; a session that moved to the top is not listed twice', () => {
    // d got a new message (now newest); c was pushed out of the fresh first page.
    const fresh = { items: [row('d', 0), row('a', 1), row('b', 2)], nextCursor: 'x' };
    const next = mergeFirstSessionsPage(old, fresh);
    expect(next.pages).toHaveLength(2);
    expect(next.pageParams).toEqual(old.pageParams);
    expect(flatten(next).map((s) => s.id)).toEqual(['d', 'a', 'b', 'c', 'e']);
    expect(next.pages[0].nextCursor).toBe(old.pages[0].nextCursor);
  });

  test('a session deleted on the PC disappears; a fresh page without a next cursor is the whole list', () => {
    const fresh = { items: [row('a', 1), row('c', 3), row('d', 4)], nextCursor: 'x' };
    expect(flatten(mergeFirstSessionsPage(old, fresh)).map((s) => s.id)).toEqual(['a', 'c', 'd', 'e']);
    const all = { items: [row('a', 1)], nextCursor: null };
    const whole = mergeFirstSessionsPage(old, all);
    expect(whole.pages).toHaveLength(1);
    expect(flatten(whole).map((s) => s.id)).toEqual(['a']);
  });
});
