/**
 * Screen Peek remembers where you were zoomed for the rest of the app session — peeking at the same terminal or
 * build output again opens right on it. Kept in memory only (a fresh launch starts at fit).
 */
import { clampZoom, FIT_VIEW, isZoomed, type PeekView } from './peek-format';

let remembered: PeekView | null = null;

export function rememberPeekView(view: PeekView): void {
  remembered = isZoomed(view.zoom) ? { zoom: clampZoom(view.zoom), center: { ...view.center } } : null;
}

/** The last zoomed-in view, or fit. */
export function recallPeekView(): PeekView {
  return remembered ? { zoom: remembered.zoom, center: { ...remembered.center } } : FIT_VIEW;
}

/** Tests. */
export function forgetPeekView(): void {
  remembered = null;
}
