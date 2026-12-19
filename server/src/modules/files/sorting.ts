/** Sorting and keyset paging for folder listings. Folders always come before files. */

export type SortKey = 'name' | 'date' | 'size';
export type SortOrder = 'asc' | 'desc';

/** What sorting needs from an entry (also what a cursor remembers). */
export interface SortFields {
  name: string;
  type: 'dir' | 'file';
  /** null for folders. */
  size: number | null;
  mtimeMs: number;
}

/** Name: A→Z. Date and size: newest / largest first. */
export function defaultOrder(sort: SortKey): SortOrder {
  return sort === 'name' ? 'asc' : 'desc';
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function byName(a: SortFields, b: SortFields): number {
  const c = collator.compare(a.name, b.name);
  if (c !== 0) return c;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * A total order (no two different names compare equal), which keyset paging relies on:
 * folders first, then the sort key in the requested order, then name A→Z as the tie-breaker.
 */
export function makeComparator(sort: SortKey, order: SortOrder): (a: SortFields, b: SortFields) => number {
  const sign = order === 'asc' ? 1 : -1;
  return (a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    if (sort === 'name') return sign * byName(a, b);
    const primary = sort === 'date' ? a.mtimeMs - b.mtimeMs : (a.size ?? 0) - (b.size ?? 0);
    if (primary !== 0) return sign * Math.sign(primary);
    return byName(a, b);
  };
}

// ---- cursor ----

interface CursorPayload {
  v: 1;
  s: SortKey;
  o: SortOrder;
  n: string;
  t: 'dir' | 'file';
  z: number | null;
  m: number;
}

/** Opaque cursor = the last item of the page plus the sort it was made for. */
export function encodeCursor(last: SortFields, sort: SortKey, order: SortOrder): string {
  const payload: CursorPayload = { v: 1, s: sort, o: order, n: last.name, t: last.type, z: last.size, m: last.mtimeMs };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/** The position a cursor points after, or null when it is malformed or made for another sort. */
export function decodeCursor(cursor: string, sort: SortKey, order: SortOrder): SortFields | null {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  let p: Partial<CursorPayload>;
  try {
    p = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<CursorPayload>;
  } catch {
    return null;
  }
  if (!p || typeof p !== 'object' || p.v !== 1 || p.s !== sort || p.o !== order) return null;
  if (typeof p.n !== 'string' || (p.t !== 'dir' && p.t !== 'file')) return null;
  if (p.z !== null && (typeof p.z !== 'number' || !Number.isFinite(p.z))) return null;
  if (typeof p.m !== 'number' || !Number.isFinite(p.m)) return null;
  return { name: p.n, type: p.t, size: p.z ?? null, mtimeMs: p.m };
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/**
 * Sorts `all` and returns the page that starts right after `after` (keyset paging: a file added
 * or removed between requests doesn't shift or repeat items).
 */
export function paginate<T extends SortFields>(
  all: readonly T[],
  sort: SortKey,
  order: SortOrder,
  limit: number,
  after: SortFields | null,
): Page<T> {
  const cmp = makeComparator(sort, order);
  const sorted = [...all].sort(cmp);
  let start = 0;
  if (after) {
    // First index strictly after the cursor position (binary search — sorted is in cmp order).
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cmp(sorted[mid]!, after) <= 0) lo = mid + 1;
      else hi = mid;
    }
    start = lo;
  }
  const items = sorted.slice(start, start + limit);
  const more = start + limit < sorted.length;
  const last = items[items.length - 1];
  return { items, nextCursor: more && last ? encodeCursor(last, sort, order) : null };
}
