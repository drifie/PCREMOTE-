/**
 * Pure logic of the approval panel (design v2-01, middle phone): the question, the mono detail, the "Always allow …"
 * wording and how an answer error reads. No React — unit-tested.
 */
import { ApiError } from '@/shared/api';
import type { PendingPermission } from '../types';

const SHELL = new Set(['Bash', 'PowerShell']);
const EDIT = new Set(['Edit', 'MultiEdit', 'NotebookEdit']);

/** "mcp__github__create_issue" → "github · create_issue"; plain tool names stay as they are. */
export function toolLabel(name: string): string {
  const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
  return m ? `${m[1]} · ${m[2]}` : name || 'a tool';
}

/** The panel's question: "Allow this command?", "Allow this edit?", "Allow github · create_issue?" … */
export function approvalTitle(p: Pick<PendingPermission, 'toolName'>): string {
  if (SHELL.has(p.toolName)) return 'Allow this command?';
  if (EDIT.has(p.toolName)) return 'Allow this edit?';
  switch (p.toolName) {
    case 'Write':
      return 'Allow writing this file?';
    case 'Read':
      return 'Allow reading this file?';
    case 'WebFetch':
      return 'Allow opening this page?';
    case 'WebSearch':
      return 'Allow this web search?';
    default:
      return `Allow ${toolLabel(p.toolName)}?`;
  }
}

/** Lines shown per side of an edit / of a new file's content before "…". */
const PREVIEW_LINES = 12;
/** Edits of one MultiEdit shown before "… N more edits". */
const PREVIEW_EDITS = 3;

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/** The first `max` lines of a text, each with `prefix`, and "…" (or "… N more lines") when there is more. */
function lines(text: string, prefix: string, max = PREVIEW_LINES): string {
  const all = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  const shown = all.slice(0, max).map((l) => `${prefix}${l}`.trimEnd());
  const more = all.length - max;
  if (more > 0) shown.push(`… ${more} more line${more === 1 ? '' : 's'}`);
  return shown.join('\n');
}

/** "− old" / "+ new" lines of one edit. */
function editPreview(e: Record<string, unknown>): string | undefined {
  const before = typeof e.old_string === 'string' ? e.old_string : undefined;
  const after = typeof e.new_string === 'string' ? e.new_string : undefined;
  const out: string[] = [];
  if (before) out.push(lines(before, '− '));
  if (after !== undefined) out.push(after ? lines(after, '+ ') : '+ (removed)');
  return out.length ? out.join('\n') : undefined;
}

/**
 * The full text of what Claude asks to do, from the structured `input` (the server keeps its strings up to 2,000
 * characters with newlines; `toolInput` is a one-line, 300-character preview): the whole command, an edit's path with
 * its old → new lines, a new file's path with its first lines. Undefined when the input doesn't have that shape.
 */
function fullDetail(toolName: string, input: unknown): string | undefined {
  const i = obj(input);
  if (!i) return undefined;
  if (SHELL.has(toolName)) {
    const command = str(i.command);
    return command?.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
  }
  const path = str(i.file_path) ?? str(i.notebook_path);
  switch (toolName) {
    case 'Edit': {
      const change = editPreview(i);
      return path && change ? `${path}\n${change}` : path;
    }
    case 'MultiEdit': {
      const edits = Array.isArray(i.edits) ? i.edits.map(obj).filter((e): e is Record<string, unknown> => !!e) : [];
      const parts = edits.slice(0, PREVIEW_EDITS).map(editPreview).filter((x): x is string => !!x);
      if (edits.length > PREVIEW_EDITS) parts.push(`… ${edits.length - PREVIEW_EDITS} more edit${edits.length - PREVIEW_EDITS === 1 ? '' : 's'}`);
      return path ? [path, ...parts].join('\n') : undefined;
    }
    case 'Write': {
      const content = typeof i.content === 'string' ? i.content : undefined;
      if (!path) return undefined;
      return content ? `${path}\n${lines(content, '+ ')}` : path;
    }
    case 'NotebookEdit': {
      const source = typeof i.new_source === 'string' ? i.new_source : undefined;
      return path && source ? `${path}\n${lines(source, '+ ')}` : path;
    }
    default:
      return undefined;
  }
}

/**
 * What the mono box shows: the full command / change from `input` (multi-line, never the cut one-line preview), else
 * the one-line tool input, else the server's summary.
 */
export function approvalDetail(p: Pick<PendingPermission, 'toolInput' | 'summary' | 'toolName'> & { input?: unknown }): string {
  const full = fullDetail(p.toolName, p.input);
  if (full?.trim()) return full;
  const input = (p.toolInput ?? '').trim();
  if (input) return input;
  const summary = (p.summary ?? '').trim();
  return summary || toolLabel(p.toolName);
}

function short(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** The tertiary button: "Always allow npm test" (design), "Always allow edits", "Always allow WebFetch". */
export function alwaysLabel(p: Pick<PendingPermission, 'toolName' | 'toolInput'>): string {
  const input = (p.toolInput ?? '').trim();
  if (SHELL.has(p.toolName) && input) return `Always allow ${short(input, 28)}`;
  if (EDIT.has(p.toolName) || p.toolName === 'Write') return 'Always allow edits';
  if (p.toolName === 'Read') return 'Always allow reading files';
  return `Always allow ${toolLabel(p.toolName)}`;
}

/** The question was answered on the PC, timed out or its session stopped: the server no longer has it. */
export function isGone(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && err.code === 'permission_not_found';
}

export type Decision = 'allow' | 'deny' | 'always';

/** Body of POST /api/claude/permissions/:id for a button. */
export function answerBody(decision: Decision): { decision: 'allow' | 'deny'; always?: true } {
  if (decision === 'always') return { decision: 'allow', always: true };
  return { decision };
}
