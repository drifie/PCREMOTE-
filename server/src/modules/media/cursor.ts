/**
 * Gallery cursors: the position after the last item of a page, in newest-first order
 * (takenAt descending, then id ascending). Opaque base64url JSON; stays valid across index refreshes.
 */
export interface CursorPos {
  t: number;
  id: string;
}

export function encodeCursor(pos: CursorPos): string {
  return Buffer.from(JSON.stringify([pos.t, pos.id]), 'utf8').toString('base64url');
}

/** Null when the cursor is malformed. */
export function decodeCursor(cursor: string): CursorPos | null {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 200) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (!Array.isArray(v) || v.length !== 2) return null;
    const [t, id] = v as [unknown, unknown];
    if (typeof t !== 'number' || !Number.isFinite(t) || typeof id !== 'string' || id.length > 64) return null;
    return { t, id };
  } catch {
    return null;
  }
}

/** Newest-first comparator on (t, id). */
export function compareNewestFirst(a: CursorPos, b: CursorPos): number {
  if (a.t !== b.t) return b.t - a.t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
