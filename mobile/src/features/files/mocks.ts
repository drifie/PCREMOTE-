import { ApiError } from '@/shared/api';
import { getMockEvents } from '@/core/connection/mock-events';
import type { MockHandlers } from '@/shared/mock';
import { baseName, isDriveRoot, parentOf, pathKey } from './paths';
import type { DriveInfo, FileEntry, KnownFolder, ListResult, RootsResult, SortKey, StatResult, UploadedFile, UploadResult } from './types';

/**
 * Files section — mock handlers for /api/files/roots, /list, /stat, /upload (shapes from server/src/modules/files/).
 * Sample content matches the approved design (v2-03-files-media.jpg): D:\Projects holds invoice-tool (24 items),
 * portfolio-site (57), scripts (9), invoice-2026-12.pdf (2.4 MB · Yesterday), demo-recording.mp4 (148 MB · Mon),
 * notes.txt (3 KB · 12 Dec). Other folders are generated deterministically.
 * Errors: D:\System Volume Information → 403 access_denied · anything on Z: → 503 drive_not_responding · unknown → 404.
 * Uploads are kept in memory for the session (they show up in the folder, numbered "name (1).ext" when the name is taken);
 * uploads into C:\Windows → 403 protected_folder (like the server's protected folders).
 */

const DAY = 86_400_000;
const USER = 'C:\\Users\\me';

/** An ISO date `days` ago at hh:mm local time (relative, so the design's "Yesterday" / "Mon" / "12 Dec" hold on any day). */
function ago(days: number, h = 10, m = 0): string {
  const d = new Date(Date.now() - days * DAY);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

interface Spec {
  name: string;
  /** Folder with this many (visible) entries, generated unless listed in FOLDERS. */
  count?: number;
  size?: number;
  days?: number;
  hidden?: boolean;
  /** Exact modified time (uploaded files). */
  at?: string;
}

const dir = (name: string, count: number, days = 3, hidden = false): Spec => ({ name, count, days, hidden });
const file = (name: string, size: number, days = 1, hidden = false): Spec => ({ name, size, days, hidden });

/** Folders with hand-written content (keys: lower-case paths). */
const FOLDERS: Record<string, Spec[]> = {
  'd:\\': [
    dir('Projects', 6, 1),
    dir('Games', 4, 30),
    dir('Backups', 3, 12),
    dir('Media', 5, 8),
    dir('$RECYCLE.BIN', 0, 40, true),
    dir('System Volume Information', 0, 60, true),
  ],
  'd:\\projects': [
    dir('invoice-tool', 24, 0),
    dir('portfolio-site', 57, 2),
    dir('scripts', 9, 5),
    file('invoice-2026-12.pdf', 2_400_000, 1),
    file('demo-recording.mp4', 148_000_000, 4),
    file('notes.txt', 3_000, 6),
    file('desktop.ini', 282, 90, true),
  ],
  'c:\\': [dir('Program Files', 38, 20), dir('Users', 2, 50), dir('Windows', 112, 3), file('pagefile.sys', 8_589_934_592, 0, true)],
  [`${USER}\\desktop`.toLowerCase()]: [dir('Screenshots', 14, 1), file('todo.md', 1_200, 0), file('PC Remote.lnk', 1_400, 9)],
  [`${USER}\\pictures`.toLowerCase()]: [
    dir('Camera Roll', 31, 2),
    file('IMG_2041.jpg', 3_100_000, 0),
    file('IMG_2038.jpg', 2_800_000, 1),
    file('IMG_2027.heic', 1_900_000, 3),
    file('wallpaper.png', 6_400_000, 12),
  ],
  [`${USER}\\videos`.toLowerCase()]: [file('city-sunset.mov', 512_000_000, 2), file('demo-recording.mp4', 148_000_000, 4)],
};

/** Big generated folders (to show paging): Downloads has more rows than one page. */
const COUNTS: Record<string, number> = {
  [`${USER}\\downloads`.toLowerCase()]: 260,
  [`${USER}\\documents`.toLowerCase()]: 18,
};

const SAMPLE_DIRS = ['src', 'docs', 'tests', 'assets', 'build', 'config'];
const SAMPLE_FILES: [string, number][] = [
  ['README.md', 4_200],
  ['package.json', 1_100],
  ['index.ts', 6_800],
  ['report.pdf', 1_300_000],
  ['photo.jpg', 2_600_000],
  ['data.csv', 48_000],
  ['setup.ps1', 2_300],
  ['archive.zip', 54_000_000],
  ['clip.mp4', 88_000_000],
  ['notes.txt', 900],
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** `n` deterministic entries for a folder without hand-written content (+ one hidden ".git" in project-like folders). */
function generated(path: string, n: number): Spec[] {
  const out: Spec[] = [];
  const folders = Math.min(SAMPLE_DIRS.length, Math.floor(n / 6));
  for (let i = 0; i < folders; i++) out.push(dir(SAMPLE_DIRS[i], 3 + (hash(path + i) % 12), (i * 2) % 9));
  for (let i = 0; out.length < n; i++) {
    const [base, size] = SAMPLE_FILES[i % SAMPLE_FILES.length];
    const round = Math.floor(i / SAMPLE_FILES.length);
    const dot = base.lastIndexOf('.');
    const name = round ? `${base.slice(0, dot)}-${round + 1}${base.slice(dot)}` : base;
    out.push(file(name, size + ((hash(path + name) % 1000) * size) / 1000, (i * 3 + (hash(name) % 4)) % 40));
  }
  if (n >= 12) out.push(dir('.git', 9, 0, true));
  return out;
}

function child(path: string, name: string): string {
  return isDriveRoot(path) ? `${path.slice(0, 2)}\\${name}` : `${path}\\${name}`;
}

/** Visible entries a folder spec says it holds (its declared count). */
function declaredCount(path: string): number | null {
  const parent = parentOf(path);
  if (!parent) return null;
  const spec = specsOf(parent)?.find((s) => s.name.toLowerCase() === baseName(path).toLowerCase());
  return spec?.count ?? null;
}

const SHORTCUTS: KnownFolder[] = [
  { id: 'desktop', name: 'Desktop', path: `${USER}\\Desktop` },
  { id: 'documents', name: 'Documents', path: `${USER}\\Documents` },
  { id: 'downloads', name: 'Downloads', path: `${USER}\\Downloads` },
  { id: 'pictures', name: 'Pictures', path: `${USER}\\Pictures` },
  { id: 'videos', name: 'Videos', path: `${USER}\\Videos` },
];

const DRIVES: DriveInfo[] = [
  { name: 'C:', path: 'C:\\', totalBytes: 512_000_000_000, freeBytes: 182_400_000_000 },
  { name: 'D:', path: 'D:\\', totalBytes: 1_000_000_000_000, freeBytes: 640_200_000_000 },
];

/** How many visible entries a hand-written or sized folder has. */
function visibleCount(path: string): number {
  const key = pathKey(path);
  if (FOLDERS[key]) return FOLDERS[key].filter((x) => !x.hidden).length;
  return COUNTS[key] ?? 0;
}

/** Files uploaded in this session, per folder (lower-case path). */
const UPLOADED: Record<string, Spec[]> = {};

/** The specs of a folder that exists (with this session's uploads), or null. */
function specsOf(path: string): Spec[] | null {
  const base = baseSpecsOf(path);
  return base ? [...base, ...(UPLOADED[pathKey(path)] ?? [])] : null;
}

function baseSpecsOf(path: string): Spec[] | null {
  const key = pathKey(path);
  if (FOLDERS[key]) return FOLDERS[key];
  if (key === 'c:\\users') return [dir('me', SHORTCUTS.length + 1, 1), dir('Public', 4, 90)];
  if (key === pathKey(USER)) return SHORTCUTS.map((s) => dir(s.name, visibleCount(s.path), 1)).concat([dir('AppData', 3, 0, true), dir('OneDrive', 12, 2)]);
  if (COUNTS[key] !== undefined) return generated(key, COUNTS[key]);
  if (isDriveRoot(path)) return null;
  const parent = parentOf(path);
  if (!parent || !specsOf(parent)) return null;
  const n = declaredCount(path);
  return n === null ? null : generated(key, n);
}

function toEntry(parent: string, s: Spec): FileEntry {
  const isDir = s.count !== undefined;
  const dot = s.name.lastIndexOf('.');
  return {
    name: s.name,
    path: child(parent, s.name),
    type: isDir ? 'dir' : 'file',
    size: isDir ? null : Math.round(s.size ?? 0),
    modifiedAt: s.at ?? ago(s.days ?? 1, 9 + (hash(s.name) % 9), hash(s.name) % 60),
    ext: isDir || dot <= 0 ? '' : s.name.slice(dot + 1).toLowerCase(),
    hidden: !!s.hidden,
  };
}

/** Like the server's checkWindowsPath (server/src/modules/files/paths.ts): absolute drive paths only. */
function normalize(raw: string | undefined): string {
  if (!raw) throw new ApiError(400, 'invalid_request', "querystring must have required property 'path'");
  if (/^[\\/]{2}/.test(raw)) throw new ApiError(400, 'invalid_path', 'Invalid path: network (UNC) paths are not allowed');
  if (!/^[A-Za-z]:[\\/]/.test(raw)) throw new ApiError(400, 'invalid_path', 'Invalid path: path must be absolute and start with a drive letter, e.g. C:\\');
  let p = raw.replaceAll('/', '\\').replace(/\\{2,}/g, '\\');
  while (p.length > 3 && p.endsWith('\\')) p = p.slice(0, -1);
  return p[0].toUpperCase() + p.slice(1);
}

/** `limit` like the server's querystring schema: an integer 1–1000, default 200. */
function pageLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 200;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new ApiError(400, 'invalid_request', 'querystring/limit must be an integer from 1 to 1000');
  return n;
}

function guard(path: string) {
  if (/^z:/i.test(path)) throw new ApiError(503, 'drive_not_responding', 'Drive Z: is not responding');
  if (/^d:\\system volume information/i.test(path) || /^d:\\\$recycle\.bin/i.test(path)) throw new ApiError(403, 'access_denied', `Access denied: ${path}`);
}

/** Every entry of an existing folder (hidden ones included), or 404. */
export function mockEntries(rawPath: string): FileEntry[] {
  const path = normalize(rawPath);
  guard(path);
  const specs = specsOf(path);
  if (!specs) {
    // An existing file asked as a folder.
    const parent = parentOf(path);
    const asFile = parent ? specsOf(parent)?.find((s) => s.name.toLowerCase() === baseName(path).toLowerCase() && s.count === undefined) : null;
    if (asFile) throw new ApiError(400, 'not_a_directory', `Not a folder: ${path}`);
    throw new ApiError(404, 'not_found', `Not found: ${path}`);
  }
  return specs.map((s) => toEntry(path, s));
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Folders first, then the sort key (server: sorting.ts makeComparator). */
function compare(sort: SortKey, order: 'asc' | 'desc') {
  const sign = order === 'asc' ? 1 : -1;
  return (a: FileEntry, b: FileEntry) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    const byName = collator.compare(a.name, b.name);
    if (sort === 'name') return sign * byName;
    const primary = sort === 'date' ? Date.parse(a.modifiedAt) - Date.parse(b.modifiedAt) : (a.size ?? 0) - (b.size ?? 0);
    return primary !== 0 ? sign * Math.sign(primary) : byName;
  };
}

export function mockList(query: Record<string, string>): ListResult {
  const path = normalize(query.path);
  const sort = (['name', 'date', 'size'].includes(query.sort) ? query.sort : 'name') as SortKey;
  const order = query.order === 'asc' || query.order === 'desc' ? query.order : sort === 'name' ? 'asc' : 'desc';
  const showHidden = query.showHidden === 'true';
  const limit = pageLimit(query.limit);
  const visible = mockEntries(path).filter((e) => showHidden || !e.hidden);
  const sorted = [...visible].sort(compare(sort, order));
  // Mock cursor = "<sort>:<order>:<offset>" (the real one is an opaque keyset cursor).
  let start = 0;
  if (query.cursor) {
    const [s, o, n] = query.cursor.split(':');
    if (s !== sort || o !== order || !Number.isFinite(Number(n))) throw new ApiError(400, 'invalid_cursor', 'Invalid cursor for this sort');
    start = Number(n);
  }
  const items = sorted.slice(start, start + limit);
  const more = start + limit < sorted.length;
  return { path, parent: parentOf(path), items, nextCursor: more ? `${sort}:${order}:${start + limit}` : null, total: sorted.length };
}

export function mockStat(rawPath: string): StatResult {
  const path = normalize(rawPath);
  guard(path);
  const parent = parentOf(path);
  if (!parent) {
    if (!DRIVES.some((d) => d.path === path)) throw new ApiError(404, 'not_found', `Not found: ${path}`);
    const at = ago(200);
    return { name: path.slice(0, 2), path, type: 'dir', size: null, modifiedAt: at, ext: '', hidden: false, parent: null, createdAt: at };
  }
  const entry = mockEntries(parent).find((e) => e.name.toLowerCase() === baseName(path).toLowerCase());
  if (!entry) throw new ApiError(404, 'not_found', `Not found: ${path}`);
  return { ...entry, parent, createdAt: ago(120) };
}

export const mockRoots: RootsResult = { drives: DRIVES, shortcuts: SHORTCUTS };

/** "photo.jpg" → "photo (1).jpg", "photo (2).jpg" … — the first name not taken (case-insensitive, like Windows). */
export function numberedName(name: string, taken: (n: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; i < 1000; i++) {
    const next = `${stem} (${i})${ext}`;
    if (!taken(next)) return next;
  }
  throw new ApiError(409, 'already_exists', `No free name for ${name}`);
}

interface MockUploadBody {
  files?: { uri: string; name: string; type: string }[];
}

/** POST /api/files/upload?dir&conflict=rename — saves into the session's in-memory folder. */
export function mockUpload(query: Record<string, string>, body: unknown): UploadResult {
  if (!query.dir) throw new ApiError(400, 'invalid_request', "querystring must have required property 'dir'");
  const dir = normalize(query.dir);
  guard(dir);
  if (/^c:\\windows/i.test(dir)) throw new ApiError(403, 'protected_folder', 'Uploads into the PC Remote program, its data or Windows Startup folders are not allowed');
  const existing = mockEntries(dir);
  const files = (body as MockUploadBody | null)?.files ?? [];
  if (!files.length) throw new ApiError(400, 'no_file', 'The upload contained no file');
  const key = pathKey(dir);
  const items: UploadedFile[] = [];
  for (const f of files) {
    const original = f.name.replace(/[\\/:*?"<>|]/g, '_') || 'file';
    const names = new Set([...existing.map((e) => e.name.toLowerCase()), ...(UPLOADED[key] ?? []).map((s) => s.name.toLowerCase())]);
    const name = numberedName(original, (n) => names.has(n.toLowerCase()));
    const size = 200_000 + (hash(f.uri + f.name) % 4_800_000);
    const spec: Spec = { name, size, at: new Date().toISOString() };
    (UPLOADED[key] ??= []).push(spec);
    items.push({ ...(toEntry(dir, spec) as UploadedFile), originalName: f.name, renamed: name !== original, overwritten: false });
  }
  return { dir, items };
}

/** Tests only: forget this session's uploads. */
export function resetMockUploads(): void {
  for (const k of Object.keys(UPLOADED)) delete UPLOADED[k];
}

export const filesMocks: MockHandlers = {
  'GET /api/files/roots': () => mockRoots,
  'GET /api/files/list': (req) => mockList(req.query),
  'GET /api/files/stat': (req) => mockStat(req.query.path),
  'POST /api/files/upload': (req) => {
    const result = mockUpload(req.query, req.body);
    // Like the server: one files.uploaded per saved file (mock mode only — nobody listens to this source in tests).
    for (const item of result.items) getMockEvents().emit('files.uploaded', { dir: result.dir, ...item });
    return result;
  },
};
