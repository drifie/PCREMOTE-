import { randomUUID } from 'node:crypto';
import type { EventBus } from '../../../shared/bus.ts';
import type { JsonStore } from '../../../shared/store.ts';
import { ApiError } from '../errors.ts';
import { MAX_PROMPTS, type Prompt, type PromptInput, type PromptPatch } from './types.ts';
import { normalizeCwd, normalizeText, normalizeTitle } from './validate.ts';

/**
 * Saved prompts (store "claude.prompts"). All writes go through JsonStore.update(), so they are
 * atomic and serialized. Entries in the file that don't look like prompts are left untouched.
 */

export type PromptChange = 'created' | 'updated' | 'deleted' | 'used';

export interface PromptLibraryOptions {
  now?: () => Date;
  /** Publishes "claude.prompts.changed" { action, id } so open phones can refresh. */
  bus?: EventBus;
  maxPrompts?: number;
}

export function isPrompt(v: unknown): v is Prompt {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    typeof p.title === 'string' &&
    typeof p.text === 'string' &&
    typeof p.createdAt === 'string' &&
    typeof p.updatedAt === 'string' &&
    (p.cwd === undefined || typeof p.cwd === 'string') &&
    (p.lastUsedAt === undefined || typeof p.lastUsedAt === 'string')
  );
}

/** Most recently used or edited first. */
export function comparePrompts(a: Prompt, b: Prompt): number {
  const ka = a.lastUsedAt && a.lastUsedAt > a.updatedAt ? a.lastUsedAt : a.updatedAt;
  const kb = b.lastUsedAt && b.lastUsedAt > b.updatedAt ? b.lastUsedAt : b.updatedAt;
  if (ka !== kb) return ka < kb ? 1 : -1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Copy with a stable key order and without unknown fields. */
function clean(p: Prompt): Prompt {
  const out: Prompt = { id: p.id, title: p.title, text: p.text, createdAt: p.createdAt, updatedAt: p.updatedAt };
  if (p.cwd !== undefined) out.cwd = p.cwd;
  if (p.lastUsedAt !== undefined) out.lastUsedAt = p.lastUsedAt;
  return out;
}

const corrupt = () => new ApiError(500, 'store_corrupt', 'The prompt library file is damaged');

export class PromptLibrary {
  #store: JsonStore<unknown>;
  #now: () => Date;
  #bus: EventBus | undefined;
  #max: number;

  constructor(store: JsonStore<unknown>, opts: PromptLibraryOptions = {}) {
    this.#store = store;
    this.#now = opts.now ?? (() => new Date());
    this.#bus = opts.bus;
    this.#max = opts.maxPrompts ?? MAX_PROMPTS;
  }

  async #readRaw(): Promise<unknown[]> {
    const v = await this.#store.read();
    if (!Array.isArray(v)) throw corrupt();
    return v;
  }

  /** Every prompt, most recently used/edited first; optional case-insensitive search in title and text. */
  async list(q?: string): Promise<Prompt[]> {
    let items = (await this.#readRaw()).filter(isPrompt).map(clean);
    const needle = q?.trim().toLowerCase();
    if (needle) items = items.filter((p) => p.title.toLowerCase().includes(needle) || p.text.toLowerCase().includes(needle));
    return items.sort(comparePrompts);
  }

  async get(id: string): Promise<Prompt | null> {
    const p = (await this.#readRaw()).find((x): x is Prompt => isPrompt(x) && x.id === id);
    return p ? clean(p) : null;
  }

  async create(input: PromptInput): Promise<Prompt> {
    const title = normalizeTitle(input.title);
    const text = normalizeText(input.text);
    const cwd = normalizeCwd(input.cwd);
    const now = this.#now().toISOString();
    const prompt: Prompt = { id: randomUUID(), title, text, createdAt: now, updatedAt: now };
    if (cwd !== undefined) prompt.cwd = cwd;
    await this.#store.update((current) => {
      if (!Array.isArray(current)) throw corrupt();
      if (current.filter(isPrompt).length >= this.#max) {
        throw new ApiError(409, 'limit_reached', `You can save at most ${this.#max} prompts`);
      }
      return [...current, prompt];
    });
    this.#publish('created', prompt.id);
    return clean(prompt);
  }

  /** Applies a partial update. Returns null if the prompt does not exist. */
  async update(id: string, patch: PromptPatch): Promise<Prompt | null> {
    const has = (k: keyof PromptPatch) => Object.hasOwn(patch, k) && patch[k] !== undefined;
    if (!has('title') && !has('text') && !Object.hasOwn(patch, 'cwd')) {
      throw new ApiError(400, 'invalid_request', 'Nothing to update: send title, text or cwd');
    }
    const title = has('title') ? normalizeTitle(patch.title) : undefined;
    const text = has('text') ? normalizeText(patch.text) : undefined;
    const setCwd = Object.hasOwn(patch, 'cwd');
    const cwd = setCwd ? normalizeCwd(patch.cwd) : undefined;
    return this.#modify(id, 'updated', (p) => {
      const next: Prompt = { ...p, updatedAt: this.#now().toISOString() };
      if (title !== undefined) next.title = title;
      if (text !== undefined) next.text = text;
      if (setCwd) {
        if (cwd === undefined) delete next.cwd;
        else next.cwd = cwd;
      }
      return next;
    });
  }

  /** Records that a prompt was used to start a session (Wave B · New session). */
  async markUsed(id: string): Promise<Prompt | null> {
    return this.#modify(id, 'used', (p) => ({ ...p, lastUsedAt: this.#now().toISOString() }));
  }

  /** Returns false if the prompt does not exist. */
  async remove(id: string): Promise<boolean> {
    // Avoid rewriting the file when the id doesn't exist.
    if (!(await this.get(id))) return false;
    let found = false as boolean;
    await this.#store.update((current) => {
      if (!Array.isArray(current)) throw corrupt();
      const next = current.filter((x) => !(isPrompt(x) && x.id === id));
      found = next.length !== current.length;
      return found ? next : current;
    });
    if (found) this.#publish('deleted', id);
    return found;
  }

  async #modify(id: string, action: PromptChange, fn: (p: Prompt) => Prompt): Promise<Prompt | null> {
    // Avoid rewriting the file when the id doesn't exist.
    if (!(await this.get(id))) return null;
    let result = null as Prompt | null;
    await this.#store.update((current) => {
      if (!Array.isArray(current)) throw corrupt();
      return current.map((x) => {
        if (!isPrompt(x) || x.id !== id) return x;
        result = clean(fn(clean(x)));
        return result;
      });
    });
    if (result) this.#publish(action, id);
    return result;
  }

  #publish(action: PromptChange, id: string): void {
    this.#bus?.publish('claude.prompts.changed', { action, id });
  }
}
