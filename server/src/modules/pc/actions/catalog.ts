import type { QuickAction } from '../../../shared/config.ts';
import { system32 } from '../process/kill-tree.ts';
import { batchArgProblem, isBatchFile } from './invocation.ts';
import { DEFAULT_TIMEOUT_SEC, MAX_TIMEOUT_SEC, type CatalogAction, type PublicAction } from './types.ts';

export const LOCK_ACTION_ID = 'lock';
export const RESTART_ACTION_ID = 'restart';
export const SHUTDOWN_ACTION_ID = 'shutdown';
/** Password required by the built-in Restart PC / Shutdown PC actions. */
export const POWER_PASSWORD = '0561';

/** Built-in "Lock PC": `rundll32.exe user32.dll,LockWorkStation`. Tests mock the runner — it is never really run. */
export function lockAction(): CatalogAction {
  return {
    id: LOCK_ACTION_ID,
    name: 'Lock PC',
    command: system32('rundll32.exe'),
    args: ['user32.dll,LockWorkStation'],
    confirm: true,
    background: false,
    timeoutSec: 15,
    builtIn: true,
  };
}

/** Built-in "Restart PC" / "Shutdown PC": `shutdown.exe /r|/s /t 0`. Password protected. */
function powerAction(id: typeof RESTART_ACTION_ID | typeof SHUTDOWN_ACTION_ID): CatalogAction {
  const restart = id === RESTART_ACTION_ID;
  return {
    id,
    name: restart ? 'Restart PC' : 'Shutdown PC',
    command: system32('shutdown.exe'),
    args: restart ? ['/r', '/t', '0'] : ['/s', '/t', '0'],
    confirm: true,
    background: false,
    timeoutSec: 15,
    builtIn: true,
    password: POWER_PASSWORD,
  };
}

export function restartAction(): CatalogAction {
  return powerAction(RESTART_ACTION_ID);
}

export function shutdownAction(): CatalogAction {
  return powerAction(SHUTDOWN_ACTION_ID);
}

const BUILT_IN_IDS = new Set([LOCK_ACTION_ID, RESTART_ACTION_ID, SHUTDOWN_ACTION_ID]);

export const ACTION_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$';
const ACTION_ID = new RegExp(ACTION_ID_PATTERN);
const NUL = /\0/;

export interface CatalogProblem {
  index: number;
  id?: string;
  reason: string;
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

/** Validates one config entry. config.json is hand-written, so every field is checked. */
function validate(raw: unknown): { action: CatalogAction } | { reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { reason: 'not an object' };
  const a = raw as Partial<Record<keyof QuickAction, unknown>>;
  if (typeof a.id !== 'string' || !ACTION_ID.test(a.id)) return { reason: 'id must match ' + ACTION_ID_PATTERN };
  if (!isNonEmptyString(a.name) || a.name.trim().length > 100) return { reason: 'name must be 1-100 characters' };
  if (!isNonEmptyString(a.command) || NUL.test(a.command)) return { reason: 'command must be a non-empty string' };
  const args = a.args ?? [];
  if (!Array.isArray(args) || !args.every((x) => typeof x === 'string' && !NUL.test(x))) {
    return { reason: 'args must be an array of strings' };
  }
  if (a.cwd !== undefined && (!isNonEmptyString(a.cwd) || NUL.test(a.cwd))) return { reason: 'cwd must be a non-empty string' };
  if (a.confirm !== undefined && typeof a.confirm !== 'boolean') return { reason: 'confirm must be true/false' };
  if (a.background !== undefined && typeof a.background !== 'boolean') return { reason: 'background must be true/false' };
  let timeoutSec = DEFAULT_TIMEOUT_SEC;
  if (a.timeoutSec !== undefined) {
    if (typeof a.timeoutSec !== 'number' || !Number.isFinite(a.timeoutSec) || a.timeoutSec <= 0 || a.timeoutSec > MAX_TIMEOUT_SEC) {
      return { reason: `timeoutSec must be a number in (0, ${MAX_TIMEOUT_SEC}]` };
    }
    timeoutSec = a.timeoutSec;
  }
  const command = a.command.trim();
  if (isBatchFile(command)) {
    const problem = batchArgProblem(command, args as string[]);
    if (problem) return { reason: problem };
  }
  return {
    action: {
      id: a.id,
      name: a.name.trim(),
      command,
      args: [...(args as string[])],
      ...(a.cwd !== undefined ? { cwd: a.cwd as string } : {}),
      confirm: a.confirm === true,
      background: a.background === true,
      timeoutSec,
      builtIn: false,
    },
  };
}

/**
 * The only things the phone can run: valid entries of config.quickActions (in config order) plus
 * the built-in lock. Invalid entries, duplicate ids and attempts to replace "lock" are skipped and reported.
 */
export class ActionCatalog {
  readonly #byId = new Map<string, CatalogAction>();
  readonly problems: CatalogProblem[] = [];

  constructor(configured: readonly unknown[] | undefined) {
    const list = Array.isArray(configured) ? configured : [];
    list.forEach((raw, index) => {
      const id = raw && typeof raw === 'object' && typeof (raw as { id?: unknown }).id === 'string' ? (raw as { id: string }).id : undefined;
      const res = validate(raw);
      if ('reason' in res) {
        this.problems.push({ index, ...(id !== undefined ? { id } : {}), reason: res.reason });
        return;
      }
      const key = res.action.id.toLowerCase();
      if (BUILT_IN_IDS.has(key)) {
        this.problems.push({ index, id: res.action.id, reason: `"${res.action.id}" is a built-in action` });
        return;
      }
      if ([...this.#byId.keys()].some((k) => k.toLowerCase() === key)) {
        this.problems.push({ index, id: res.action.id, reason: 'duplicate id' });
        return;
      }
      this.#byId.set(res.action.id, res.action);
    });
    for (const builtIn of [lockAction(), restartAction(), shutdownAction()]) {
      this.#byId.set(builtIn.id, builtIn);
    }
  }

  get(id: string): CatalogAction | undefined {
    return this.#byId.get(id);
  }

  list(): CatalogAction[] {
    return [...this.#byId.values()];
  }

  publicList(): PublicAction[] {
    return this.list().map(({ id, name, confirm, background, builtIn, password }) => ({
      id,
      name,
      confirm,
      background,
      builtIn,
      requiresPassword: Boolean(password),
    }));
  }
}
