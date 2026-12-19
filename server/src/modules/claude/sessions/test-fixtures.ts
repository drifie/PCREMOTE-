import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Builders for fake Claude Code transcripts (test-only; written to temp dirs). */

export const CWD = 'C:\\Users\\me\\proj';
let seq = 0;

function base(type: string, at: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  seq++;
  return {
    parentUuid: null,
    isSidechain: false,
    type,
    uuid: `u-${seq.toString().padStart(6, '0')}`,
    timestamp: at,
    cwd: CWD,
    sessionId: 'x',
    ...extra,
  };
}

export const rec = {
  prompt: (text: string, at: string, extra: Record<string, unknown> = {}) =>
    base('user', at, { message: { role: 'user', content: text }, origin: { kind: 'human' }, promptSource: 'typed', ...extra }),
  userBlocks: (content: unknown[], at: string, extra: Record<string, unknown> = {}) =>
    base('user', at, { message: { role: 'user', content }, ...extra }),
  meta: (text: string, at: string) => base('user', at, { isMeta: true, message: { role: 'user', content: text } }),
  toolResult: (at: string) =>
    base('user', at, { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'output' }] } }),
  text: (text: string, at: string, extra: Record<string, unknown> = {}) =>
    base('assistant', at, { message: { role: 'assistant', model: 'm', content: [{ type: 'text', text }] }, ...extra }),
  thinking: (at: string) =>
    base('assistant', at, { message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', signature: 's' }] } }),
  tool: (name: string, input: unknown, at: string) =>
    base('assistant', at, { message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${seq}`, name, input }] } }),
  system: (subtype: string, at: string) => base('system', at, { subtype, content: 'x' }),
  aiTitle: (title: string) => ({ type: 'ai-title', aiTitle: title, sessionId: 'x' }),
  summary: (summary: string) => ({ type: 'summary', summary, leafUuid: 'l' }),
  snapshot: () => ({ type: 'file-history-snapshot', messageId: 'm', snapshot: {}, isSnapshotUpdate: false }),
};

export function jsonl(records: unknown[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

export interface FakeProjects {
  dir: string;
  write(folder: string, id: string, records: unknown[] | string): Promise<string>;
  cleanup(): Promise<void>;
}

export async function makeProjectsDir(): Promise<FakeProjects> {
  const dir = await mkdtemp(join(tmpdir(), 'pcr-claude-'));
  return {
    dir,
    async write(folder, id, records) {
      await mkdir(join(dir, folder), { recursive: true });
      const file = join(dir, folder, `${id}.jsonl`);
      await writeFile(file, typeof records === 'string' ? records : jsonl(records), 'utf8');
      return file;
    },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

export const ID1 = '11111111-1111-4111-8111-111111111111';
export const ID2 = '22222222-2222-4222-8222-222222222222';
export const ID3 = '33333333-3333-4333-8333-333333333333';
