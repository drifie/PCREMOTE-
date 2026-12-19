/**
 * What a folder listing row may load from the PC. Counts ("24 items") are a folder scan each and thumbnails load the
 * whole image file, so both are limited to rows the user actually looks at.
 */
import { COUNT_MAX_FOLDERS, FIRST_SCREEN_ROWS } from './keys';

export interface RowView {
  /** The screen is the focused one (not a parent folder lower in the stack, not another tab). */
  focused: boolean;
  /** Paths of the rows on screen now, or null until the list first reports (then the first screenful counts). */
  onScreen: ReadonlySet<string> | null;
  /** Paths of every row that has been on screen. */
  seen: ReadonlySet<string>;
}

/**
 * Folder rows: true = count now, false = not now (off screen / screen hidden; a pending count is cancelled),
 * null = never — beyond the first COUNT_MAX_FOLDERS rows (folders come first, so these are the first folders).
 */
export function countMode(index: number, path: string, view: RowView): boolean | null {
  if (index >= COUNT_MAX_FOLDERS) return null;
  if (!view.focused) return false;
  return view.onScreen ? view.onScreen.has(path) : index < FIRST_SCREEN_ROWS;
}

/** File rows: load the thumbnail once the row has been on screen (it stays loaded after that). */
export function thumbnailAllowed(index: number, path: string, view: RowView): boolean {
  return index < FIRST_SCREEN_ROWS || view.seen.has(path) || !!view.onScreen?.has(path);
}
