import { ApiError } from '@/shared/api';
import type { SessionMessage } from '../types';
import {
  isRefused,
  restoredDraft,
  appendMessage,
  deliveredCopy,
  mergeNewestPage,
  chatItems,
  chatStatus,
  hasMessage,
  isBusy,
  newestFirst,
  parseBlocks,
  parseInline,
  settleEcho,
  statusLine,
  toolView,
  type MessagePages,
  type PendingMessage,
} from './model';
import { samplePermissions } from '../mocks';

const at = '2026-12-18T12:00:00.000Z';
const msg = (id: string, over: Partial<SessionMessage> = {}): SessionMessage => ({ id, role: 'assistant', text: id, at, ...over });
const pages = (...lists: SessionMessage[][]): MessagePages => ({
  pages: lists.map((items, i) => ({ items, nextCursor: i < lists.length - 1 ? lists[i + 1][0]?.id ?? null : null })),
  pageParams: lists.map((_, i) => (i ? `p${i}` : null)),
});
const pending = (localId: string, text: string, state: PendingMessage['state'] = 'sending'): PendingMessage => ({ localId, text, at, state });

describe('message pages', () => {
  test('newestFirst: newest page first, each page reversed, duplicates dropped', () => {
    // page 0 = newest (c, d), page 1 = older (a, b); "c" repeated by a live insert into the older page.
    const data = pages([msg('c'), msg('d')], [msg('a'), msg('b'), msg('c')]);
    expect(newestFirst(data).map((m) => m.id)).toEqual(['d', 'c', 'b', 'a']);
    expect(newestFirst(undefined)).toEqual([]);
  });

  test('chatItems: unsent bubbles below everything (newest first), then the conversation', () => {
    const rows = chatItems([msg('b'), msg('a')], [pending('l1', 'one'), pending('l2', 'two')]);
    expect(rows.map((r) => r.key)).toEqual(['l2', 'l1', 'b', 'a']);
    expect(rows[0].kind).toBe('pending');
  });

  test('chatItems: the same message / pending object gives the same row (memoised rows skip re-rendering)', () => {
    const a = msg('a');
    const b = msg('b');
    const p = pending('l1', 'one');
    const first = chatItems([b, a], [p]);
    // a live event adds a newer message: the existing rows are the very same objects
    const next = chatItems([msg('c'), b, a], [p]);
    expect(next[0]).toBe(first[0]);
    expect(next[2]).toBe(first[1]);
    expect(next[3]).toBe(first[2]);
    // a changed pending (failed) is a new object → a new row
    expect(chatItems([b, a], [{ ...p, state: 'failed' }])[0]).not.toBe(first[0]);
  });

  test('appendMessage adds to the newest page once; nothing loaded → undefined', () => {
    const data = pages([msg('a')], [msg('z')]);
    const next = appendMessage(data, msg('b'))!;
    expect(next.pages[0].items.map((m) => m.id)).toEqual(['a', 'b']);
    expect(next.pages[1]).toBe(data.pages[1]);
    expect(appendMessage(next, msg('b'))).toBe(next);
    expect(appendMessage(next, msg('z'))).toBe(next); // already in an older page
    expect(appendMessage(undefined, msg('x'))).toBeUndefined();
    expect(hasMessage(next, 'b')).toBe(true);
    expect(hasMessage(undefined, 'b')).toBe(false);
  });

  test('settleEcho retires the oldest sending bubble with the same (trimmed) text only', () => {
    const list = [pending('l1', 'hi', 'failed'), pending('l2', ' hi '), pending('l3', 'hi')];
    expect(settleEcho(list, msg('u', { role: 'user', text: 'hi' })).map((p) => p.localId)).toEqual(['l1', 'l3']);
    expect(settleEcho(list, msg('u', { role: 'user', text: 'other' }))).toBe(list);
    expect(settleEcho(list, msg('a', { role: 'assistant', text: 'hi' }))).toBe(list);
  });

  test('mergeNewestPage (after a reconnect): new messages join the loaded history; older pages untouched', () => {
    const ids = (d: MessagePages) => d.pages.map((p) => p.items.map((m) => m.id).join(','));
    const old: MessagePages = {
      pages: [
        { items: [msg('m4'), msg('m5'), msg('m6')], nextCursor: 'm4' },
        { items: [msg('m1'), msg('m2'), msg('m3')], nextCursor: null },
      ],
      pageParams: [null, 'm4'],
    };
    // 2 new messages; the fresh page (limit 3) overlaps at m6 → m4, m5 stay in front of it
    const merged = mergeNewestPage(old, { items: [msg('m6'), msg('m7'), msg('m8')], nextCursor: 'm6' });
    expect(ids(merged)).toEqual(['m4,m5,m6,m7,m8', 'm1,m2,m3']);
    expect(merged.pageParams).toEqual([null, 'm4']);
    // nothing new: same messages
    expect(ids(mergeNewestPage(old, { items: [msg('m4'), msg('m5'), msg('m6')], nextCursor: 'm4' }))).toEqual(['m4,m5,m6', 'm1,m2,m3']);
    // more new messages than a page: can't be joined → start from the newest page
    const jumped = mergeNewestPage(old, { items: [msg('m9'), msg('m10'), msg('m11')], nextCursor: 'm9' });
    expect(ids(jumped)).toEqual(['m9,m10,m11']);
    expect(jumped.pageParams).toEqual([null]);
    // a fresh page without a cursor is the whole transcript
    expect(ids(mergeNewestPage(old, { items: [msg('m1'), msg('m2')], nextCursor: null }))).toEqual(['m1,m2']);
  });

  test('a bubble that failed only by client timeout is still settled by the echo (the PC took it)', () => {
    const list = [{ ...pending('l1', 'hi', 'failed'), timedOut: true }, pending('l2', 'hi')];
    expect(settleEcho(list, msg('u', { role: 'user', text: 'hi' })).map((p) => p.localId)).toEqual(['l2']);
  });

  test('deliveredCopy finds the timed-out message in the transcript, not an older identical one', () => {
    const sentAt = '2026-12-18T10:00:00.000Z';
    const p: PendingMessage = { localId: 'l1', text: 'yes', at: sentAt, state: 'failed', timedOut: true };
    const newer = msg('m2', { role: 'user', text: 'yes', at: '2026-12-18T10:00:20.000Z' });
    const old = msg('m1', { role: 'user', text: 'yes', at: '2026-12-18T09:40:00.000Z' });
    const reply = msg('a1', { role: 'assistant', text: 'ok', at: '2026-12-18T10:00:30.000Z' });
    expect(deliveredCopy([reply, newer, old], p)?.id).toBe('m2');
    expect(deliveredCopy([old], p)).toBeUndefined();
    expect(deliveredCopy([reply], p)).toBeUndefined();
  });
});

describe('status', () => {
  test('a pending question means "needs you"; busy = running or waiting', () => {
    const perm = samplePermissions()[0];
    expect(chatStatus('idle', perm)).toBe('waiting_approval');
    expect(chatStatus('done', undefined)).toBe('done');
    expect(isBusy('running')).toBe(true);
    expect(isBusy('waiting_approval')).toBe(true);
    expect(isBusy('stopped')).toBe(false);
    expect(isBusy(undefined)).toBe(false);
  });

  test('status line words and tones', () => {
    expect(statusLine('waiting_approval')).toEqual({ text: 'Needs you', tone: 'amber' });
    expect(statusLine('running')).toEqual({ text: 'Running', tone: 'green' });
    expect(statusLine('error')?.tone).toBe('red');
    expect(statusLine('idle')?.tone).toBe('grey');
    expect(statusLine(undefined)).toBeNull();
  });
});

describe('tool rows', () => {
  const tool = (toolName: string, toolInput: string, text?: string) => msg('t', { role: 'tool', toolName, toolInput, text: text ?? `${toolName}: ${toolInput}` });

  test('file tools use the file name, past tense', () => {
    expect(toolView(tool('Edit', 'D:\\Projects\\invoice-tool\\src\\invoice.ts'))).toMatchObject({ icon: 'pencil', label: 'Edited invoice.ts', detailLabel: 'File' });
    expect(toolView(tool('Write', 'src/lib/validate.ts')).label).toBe('Wrote validate.ts');
    expect(toolView(tool('Read', 'C:\\a\\b.md')).label).toBe('Read b.md');
    expect(toolView(tool('Edit', '', 'Edit')).label).toBe('Edited a file');
  });

  test('commands: the description when Claude gave one, else "Ran <command>"', () => {
    expect(toolView(tool('Bash', 'npm run build', 'Ran the build · passed'))).toMatchObject({ icon: 'play.circle', label: 'Ran the build · passed', detail: 'npm run build', detailLabel: 'Command' });
    expect(toolView(tool('Bash', 'npm test')).label).toBe('Ran npm test');
    expect(toolView(tool('PowerShell', '', 'PowerShell')).label).toBe('Ran a command');
  });

  test('search, web, agents, to-dos and unknown tools', () => {
    expect(toolView(tool('Grep', 'TODO in src')).label).toBe('Searched for TODO in src');
    expect(toolView(tool('WebSearch', 'expo sdk 58')).label).toBe('Searched the web for “expo sdk 58”');
    expect(toolView(tool('WebFetch', 'https://docs.expo.dev/x?y=1')).label).toBe('Opened docs.expo.dev');
    expect(toolView(tool('Task', 'Find the bug', 'Find the bug')).label).toBe('Find the bug');
    expect(toolView(tool('TodoWrite', '3 todos')).label).toBe('Updated the to-do list');
    expect(toolView(tool('mcp__x__y', '{"a":1}'))).toMatchObject({ label: 'Used mcp__x__y', detail: '{"a":1}', detailLabel: 'Input' });
    expect(toolView(msg('t', { role: 'tool', text: 'Doing a thing', toolName: 'Custom', toolInput: 'x' })).label).toBe('Doing a thing');
  });
});

describe('markdown subset', () => {
  test('inline code and bold, everything else literal', () => {
    expect(parseInline('run `npm test` **now** please')).toEqual([
      { kind: 'text', text: 'run ' },
      { kind: 'code', text: 'npm test' },
      { kind: 'text', text: ' ' },
      { kind: 'bold', text: 'now' },
      { kind: 'text', text: ' please' },
    ]);
    expect(parseInline('a * b `unclosed')).toEqual([{ kind: 'text', text: 'a * b `unclosed' }]);
  });

  test('blocks: paragraphs, headings, bullets, numbered items, fenced code (also unclosed)', () => {
    const blocks = parseBlocks('## Plan\nFirst line\nsecond line\n\n- one\n* two\n1. three\n2) four\n\n```ts\nconst a = 1;\n\n  b();\n```\nAfter\r\n```\nopen');
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'bullet', 'bullet', 'bullet', 'bullet', 'code', 'paragraph', 'code']);
    expect(blocks[1]).toEqual({ kind: 'paragraph', inline: [{ kind: 'text', text: 'First line\nsecond line' }] });
    expect(blocks.slice(2, 6).map((b) => (b.kind === 'bullet' ? b.marker : ''))).toEqual(['•', '•', '1.', '2.']);
    expect(blocks[6]).toEqual({ kind: 'code', text: 'const a = 1;\n\n  b();', lang: 'ts' });
    expect(blocks[8]).toEqual({ kind: 'code', text: 'open', lang: '' });
    expect(parseBlocks('   \n\n')).toEqual([]);
  });
});

test('refused (400 / 413) messages go back to the composer; network, conflicts and PC errors stay retryable', () => {
  expect(isRefused(new ApiError(400, 'attachments_too_large', 'x'))).toBe(true);
  expect(isRefused(new ApiError(400, 'attachment_not_found', 'x'))).toBe(true);
  expect(isRefused(new ApiError(400, 'too_many_attachments', 'x'))).toBe(true);
  expect(isRefused(new ApiError(413, 'payload_too_large', 'x'))).toBe(true);
  expect(isRefused(new ApiError(0, 'network', 'x'))).toBe(false);
  expect(isRefused(new ApiError(409, 'too_many_sessions', 'x'))).toBe(false);
  expect(isRefused(new ApiError(502, 'start_failed', 'x'))).toBe(false);
  expect(isRefused(new Error('x'))).toBe(false);
});

test('the refused text returns before anything typed since', () => {
  expect(restoredDraft('See this', '')).toBe('See this');
  expect(restoredDraft('See this', '  ')).toBe('See this');
  expect(restoredDraft('See this', 'and more')).toBe('See this\nand more');
  expect(restoredDraft('', 'typed')).toBe('typed');
});
