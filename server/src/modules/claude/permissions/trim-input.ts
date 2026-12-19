import { truncate } from '../text.ts';

/**
 * Bounded copy of a tool input for the phone: long strings are cut, big arrays/objects and deep
 * nesting are elided, and the JSON of the result stays under a size limit. Never throws (cycles,
 * BigInt, getters that throw…) and never returns the original object.
 */

export interface TrimLimits {
  maxString: number;
  maxItems: number;
  maxDepth: number;
  maxJson: number;
}

export const DEFAULT_TRIM_LIMITS: TrimLimits = { maxString: 2_000, maxItems: 50, maxDepth: 6, maxJson: 16_000 };

const MORE = (n: number) => `… ${n} more`;

function trimValue(v: unknown, lim: TrimLimits, depth: number, seen: WeakSet<object>): unknown {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'string') return truncate(v, lim.maxString);
  if (typeof v === 'bigint') return v.toString();
  if (typeof v !== 'object') return undefined; // functions, symbols, undefined
  if (seen.has(v)) return '[Circular]';
  if (depth >= lim.maxDepth) return Array.isArray(v) ? '[…]' : '{…}';
  seen.add(v);
  try {
    if (Array.isArray(v)) {
      const out = v.slice(0, lim.maxItems).map((x) => trimValue(x, lim, depth + 1, seen) ?? null);
      if (v.length > lim.maxItems) out.push(MORE(v.length - lim.maxItems));
      return out;
    }
    const out: Record<string, unknown> = {};
    const keys = Object.keys(v);
    for (const k of keys.slice(0, lim.maxItems)) {
      let x: unknown;
      try {
        x = (v as Record<string, unknown>)[k];
      } catch {
        continue;
      }
      const t = trimValue(x, lim, depth + 1, seen);
      if (t !== undefined) out[truncate(k, 200)] = t;
    }
    if (keys.length > lim.maxItems) out['…'] = MORE(keys.length - lim.maxItems);
    return out;
  } finally {
    seen.delete(v);
  }
}

function jsonLength(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    return Infinity;
  }
}

export function trimInput(input: unknown, limits: Partial<TrimLimits> = {}): unknown {
  const lim = { ...DEFAULT_TRIM_LIMITS, ...limits };
  let out = trimValue(input, lim, 0, new WeakSet());
  // Still too big (many medium strings): cut strings harder, then fall back to a JSON preview.
  for (const maxString of [500, 100]) {
    if (jsonLength(out) <= lim.maxJson) return out ?? null;
    out = trimValue(input, { ...lim, maxString: Math.min(maxString, lim.maxString) }, 0, new WeakSet());
  }
  if (jsonLength(out) <= lim.maxJson) return out ?? null;
  let text = '';
  try {
    text = JSON.stringify(out) ?? '';
  } catch {
    text = '';
  }
  return { truncated: true, preview: truncate(text, Math.max(1, lim.maxJson - 100)) };
}
