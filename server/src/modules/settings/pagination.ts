import { ApiError } from './errors.ts';

/** Opaque offset cursors for `?limit=&cursor=` lists. */

export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): number {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const o = (v as { o?: unknown } | null)?.o;
    if (typeof o === 'number' && Number.isSafeInteger(o) && o >= 0) return o;
  } catch {
    // fall through
  }
  throw new ApiError(400, 'invalid_cursor', 'Invalid cursor');
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export function paginate<T>(all: readonly T[], limit: number, cursor: string | undefined): Page<T> {
  const offset = cursor ? decodeCursor(cursor) : 0;
  const items = all.slice(offset, offset + limit);
  const end = offset + items.length;
  return { items, nextCursor: end < all.length ? encodeCursor(end) : null };
}
