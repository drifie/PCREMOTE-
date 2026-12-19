import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { readRecordsBackward, readRecordsForward } from './jsonl.ts';

let dir: string;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pcr-jsonl-'));
});
after(() => rm(dir, { recursive: true, force: true }));

async function file(name: string, content: string | Buffer): Promise<string> {
  const f = join(dir, name);
  await writeFile(f, content);
  return f;
}

async function forward(f: string, start = 0) {
  const out: unknown[] = [];
  const res = await readRecordsForward(f, start, (r) => {
    out.push(r);
  });
  return { out, ...res };
}

describe('readRecordsForward', () => {
  it('reads every line, skipping blank and invalid ones', async () => {
    const f = await file('a.jsonl', '{"n":1}\n\n  \nnot json\n{"n":2}\r\n{"n":3}\n');
    const r = await forward(f);
    assert.deepEqual(r.out, [{ n: 1 }, { n: 2 }, { n: 3 }]);
    assert.equal(r.skipped, 1);
    assert.equal(r.endOffset, (await stat(f)).size);
    assert.equal(r.stopped, false);
  });

  it('strips a UTF-8 BOM and decodes multi-byte text split across chunks', async () => {
    const big = 'é😀'.repeat(200_000); // > 256 KiB, multi-byte chars straddle chunk boundaries
    const f = await file('b.jsonl', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${JSON.stringify({ big })}\n{"n":2}\n`)]));
    const r = await forward(f);
    assert.equal((r.out[0] as { big: string }).big, big);
    assert.deepEqual(r.out[1], { n: 2 });
  });

  it('leaves an unterminated, incomplete last line for later and resumes from endOffset', async () => {
    const f = await file('c.jsonl', '{"n":1}\n{"n":');
    const r1 = await forward(f);
    assert.deepEqual(r1.out, [{ n: 1 }]);
    assert.equal(r1.endOffset, 8);
    await appendFile(f, '2}\n{"n":3}');
    const r2 = await forward(f, r1.endOffset);
    assert.deepEqual(r2.out, [{ n: 2 }, { n: 3 }]); // complete final line without "\n" is consumed
    assert.equal(r2.endOffset, (await stat(f)).size);
  });

  it('stops when the callback returns false and reports where', async () => {
    const f = await file('d.jsonl', '{"n":1}\n{"n":2}\n{"n":3}\n');
    const seen: unknown[] = [];
    const r = await readRecordsForward(f, 0, (rec) => {
      seen.push(rec);
      if (seen.length === 2) return false;
    });
    assert.equal(r.stopped, true);
    assert.equal(r.endOffset, 16);
    assert.deepEqual(seen, [{ n: 1 }, { n: 2 }]);
  });

  it('reports byte offsets of each line', async () => {
    const f = await file('e.jsonl', '{"a":"ü"}\n{"b":2}\n');
    const offsets: number[] = [];
    await readRecordsForward(f, 0, (_r, off) => {
      offsets.push(off);
    });
    assert.deepEqual(offsets, [0, Buffer.byteLength('{"a":"ü"}\n')]);
  });

  it('skips an over-long line without buffering it and keeps reading', async () => {
    const huge = JSON.stringify({ huge: 'z'.repeat(700_000) });
    const f = await file('long.jsonl', `{"n":1}\n${huge}\n{"n":2}\n`);
    const out: unknown[] = [];
    const r = await readRecordsForward(f, 0, (rec) => {
      out.push(rec);
    }, 300_000);
    assert.deepEqual(out, [{ n: 1 }, { n: 2 }]);
    assert.equal(r.skipped, 1);
    // An over-long final line is consumed (skipped), not retried forever.
    const g = await file('long2.jsonl', `{"n":1}\n${huge}`);
    const r2 = await readRecordsForward(g, 0, () => {}, 300_000);
    assert.equal(r2.endOffset, (await stat(g)).size);
  });

  it('handles an empty file and a missing file', async () => {
    const f = await file('empty.jsonl', '');
    assert.deepEqual(await forward(f), { out: [], endOffset: 0, stopped: false, skipped: 0 });
    await assert.rejects(readRecordsForward(join(dir, 'nope.jsonl'), 0, () => {}), { code: 'ENOENT' });
  });
});

describe('readRecordsBackward', () => {
  it('yields records newest first', async () => {
    const lines = Array.from({ length: 50 }, (_, i) => JSON.stringify({ n: i, pad: 'x'.repeat(20_000) }));
    const f = await file('g.jsonl', `${lines.join('\n')}\n`);
    const seen: number[] = [];
    const stopped = await readRecordsBackward(f, (await stat(f)).size, 10 * 1024 * 1024, (r) => {
      seen.push((r as { n: number }).n);
    });
    assert.equal(stopped, false);
    assert.deepEqual(seen, Array.from({ length: 50 }, (_, i) => 49 - i));
  });

  it('stops early and respects the byte budget', async () => {
    const lines = Array.from({ length: 100 }, (_, i) => JSON.stringify({ n: i, pad: 'y'.repeat(9_990) }));
    const f = await file('h.jsonl', `${lines.join('\n')}\n`);
    const size = (await stat(f)).size;
    const seen: number[] = [];
    await readRecordsBackward(f, size, 50_000, (r) => {
      seen.push((r as { n: number }).n);
    });
    assert.ok(seen.length >= 3 && seen.length <= 5, `read ${seen.length} lines within 50 kB`);
    assert.equal(seen[0], 99);
    const first: number[] = [];
    assert.equal(await readRecordsBackward(f, size, size, (r) => (first.push((r as { n: number }).n), false)), true);
    assert.deepEqual(first, [99]);
  });

  it('reads the first line of the file and lines without trailing newline', async () => {
    const f = await file('i.jsonl', '{"n":0}\n{"n":1}');
    const seen: unknown[] = [];
    await readRecordsBackward(f, (await stat(f)).size, 1000, (r) => {
      seen.push(r);
    });
    assert.deepEqual(seen, [{ n: 1 }, { n: 0 }]);
  });
});
