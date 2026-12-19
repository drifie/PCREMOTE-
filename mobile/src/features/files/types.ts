/**
 * Shapes of the PC's /api/files/* answers (server/src/modules/files/browser.ts, drives.ts, known-folders.ts).
 */

/** One row of a folder listing. */
export interface FileEntry {
  name: string;
  /** Absolute, normalized Windows path — pass it back as `path` to list / stat / download. */
  path: string;
  type: 'dir' | 'file';
  /** Bytes; null for folders. */
  size: number | null;
  /** ISO date. */
  modifiedAt: string;
  /** Lower-case extension without the dot ("" for none and for folders). */
  ext: string;
  hidden: boolean;
}

/** GET /api/files/list */
export interface ListResult {
  path: string;
  parent: string | null;
  items: FileEntry[];
  nextCursor: string | null;
  /** Entries in the folder after the hidden filter (all pages). */
  total: number;
}

/** GET /api/files/stat */
export interface StatResult extends FileEntry {
  parent: string | null;
  createdAt: string;
}

export interface DriveInfo {
  /** "C:" */
  name: string;
  /** "C:\\" */
  path: string;
  totalBytes: number | null;
  freeBytes: number | null;
}

export type KnownFolderId = 'desktop' | 'documents' | 'downloads' | 'pictures' | 'videos';

export interface KnownFolder {
  id: KnownFolderId;
  name: string;
  path: string;
}

/** GET /api/files/roots */
export interface RootsResult {
  drives: DriveInfo[];
  shortcuts: KnownFolder[];
}

export type SortKey = 'name' | 'date' | 'size';
export type SortOrder = 'asc' | 'desc';

export interface ListPrefs {
  sort: SortKey;
  order: SortOrder;
  showHidden: boolean;
}

/** One saved file of POST /api/files/upload (server/src/modules/files/upload.ts UploadedFile). */
export interface UploadedFile extends FileEntry {
  type: 'file';
  size: number;
  /** The name the phone sent (before sanitizing / numbering). */
  originalName: string;
  /** Saved under another name because the name was taken ("photo (1).jpg"). */
  renamed: boolean;
  overwritten: boolean;
}

/** POST /api/files/upload?dir&conflict → 200 */
export interface UploadResult {
  dir: string;
  items: UploadedFile[];
}
