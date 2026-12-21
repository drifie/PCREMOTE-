/**
 * Screen Peek — pure logic (unit-tested): zoom maths, the "● Live · 5s ago" chip, route params, retry backoff,
 * Save file names and error wording. No React, no native modules.
 */
import { CHROME_MAX_SCALE } from '@/core/ui/chrome';
import { formatAgo } from '@/core/ui/format';

export const MIN_ZOOM = 1;
/** 6× of a fitted 4K desktop is past 1:1 pixels on a 3× iPhone screen — more only shows JPEG blocks. */
export const MAX_ZOOM = 6;
/** Double-tap / zoom-chip target when at fit. */
export const TAP_ZOOM = 2.5;
/** Below this the view counts as "at fit" (UIScrollView settles at 1.0000x-ish values). */
const FIT_EPSILON = 0.05;

export interface Size {
  w: number;
  h: number;
}
/** A point on the image as fractions of its width/height (0..1). */
export interface Point {
  x: number;
  y: number;
}
export interface PeekView {
  zoom: number;
  center: Point;
}

export const FIT_VIEW: PeekView = { zoom: 1, center: { x: 0.5, y: 0.5 } };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function clampZoom(zoom: number): number {
  return Number.isFinite(zoom) ? clamp(zoom, MIN_ZOOM, MAX_ZOOM) : MIN_ZOOM;
}

export function isZoomed(zoom: number): boolean {
  return zoom > MIN_ZOOM + FIT_EPSILON;
}

/** One decimal, no trailing ".0": 1 → "1", 1.62 → "1.6", 2.0 → "2". */
function oneDecimal(zoom: number): string {
  const r = Math.round(clampZoom(zoom) * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** Zoom chip: "1×", "1.6×". */
export function zoomLabel(zoom: number): string {
  return `${oneDecimal(zoom)}×`;
}

/** VoiceOver: "Zoom 1.6 times". */
export function spokenZoom(zoom: number): string {
  return `Zoom ${oneDecimal(zoom)} times`;
}

/** The image fitted inside the viewport (aspect kept) — the size of the zoomable content at 1×. */
export function fitSize(image: Size | null, viewport: Size): Size {
  if (!image || image.w <= 0 || image.h <= 0 || viewport.w <= 0 || viewport.h <= 0) return { ...viewport };
  const scale = Math.min(viewport.w / image.w, viewport.h / image.h);
  return { w: image.w * scale, h: image.h * scale };
}

/**
 * Transform-based zoom (web / Android — iOS uses UIScrollView's native zoom): the translate that puts `center` of a
 * `fit`-sized view (centred in the viewport, scaled about its own middle) in the middle of the viewport, clamped so no
 * gap opens at an edge, and centred on any axis where the zoomed image is still smaller than the viewport.
 */
export function zoomTranslate(fit: Size, viewport: Size, view: PeekView): { x: number; y: number } {
  const z = clampZoom(view.zoom);
  const axis = (len: number, port: number, c: number) => {
    const scaled = len * z;
    if (scaled <= port) return 0;
    const max = (scaled - port) / 2;
    return clamp(scaled * (0.5 - clamp(c, 0, 1)), -max, max);
  };
  return { x: axis(fit.w, viewport.w, view.center.x), y: axis(fit.h, viewport.h, view.center.y) };
}

/**
 * The rect (in unzoomed content points) that UIScrollView's zoomToRect needs to show `view`:
 * a viewport-shaped window 1/zoom the size, centred on the point.
 */
export function zoomRect(fit: Size, viewport: Size, view: PeekView): { x: number; y: number; width: number; height: number } {
  const z = clampZoom(view.zoom);
  const width = viewport.w / z;
  const height = viewport.h / z;
  return { x: clamp(view.center.x, 0, 1) * fit.w - width / 2, y: clamp(view.center.y, 0, 1) * fit.h - height / 2, width, height };
}

/** Where the middle of the viewport is on the image, from a UIScrollView scroll event (offset in zoomed points). */
export function centerFromScroll(offset: { x: number; y: number }, zoom: number, fit: Size, viewport: Size): Point {
  const z = clampZoom(zoom);
  const axis = (off: number, len: number, port: number) => (len * z <= port || len <= 0 ? 0.5 : clamp((off + port / 2) / (len * z), 0, 1));
  return { x: axis(offset.x, fit.w, viewport.w), y: axis(offset.y, fit.h, viewport.h) };
}

/**
 * A viewport point (touch) → fraction of the image (0..1), for remote control.
 * `center` is by definition the image point at the viewport's middle, so the
 * fraction is the centre plus the point's offset from the middle, in image
 * units (offset / (zoom × fit size)). Clamped to the image — touches in the
 * letterbox margins land on the nearest edge, never outside the desktop.
 */
export function fractionFromViewport(point: Point, viewport: Size, fit: Size, view: PeekView): Point {
  const z = clampZoom(view.zoom);
  const axis = (p: number, port: number, len: number, c: number) =>
    len > 0 && port > 0 ? clamp(c + (p - port / 2) / (z * len), 0, 1) : clamp(c, 0, 1);
  return {
    x: axis(point.x, viewport.w, fit.w, view.center.x),
    y: axis(point.y, viewport.h, fit.h, view.center.y),
  };
}

/** Control mode: a touch that moved at least this far (pt) is a drag on the PC, not a tap. */
export const CONTROL_DRAG_MIN_PX = 14;
/** Control mode: a still press at least this long (ms) is a right-click (context menu). */
export const CONTROL_LONG_PRESS_MS = 500;
/** Control mode: two taps within this window (ms) are a double-click, not two clicks. */
export const CONTROL_DOUBLE_TAP_MS = 300;

export type ControlGestureKind = 'tap' | 'longPress' | 'drag';

/** Classify a released touch in control mode from its start/end points and duration. */
export function classifyControlGesture(start: Point, end: Point, durationMs: number): ControlGestureKind {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.hypot(dx, dy) > CONTROL_DRAG_MIN_PX) return 'drag';
  if (durationMs >= CONTROL_LONG_PRESS_MS) return 'longPress';
  return 'tap';
}

/** Double-tap: at fit → zoom in on the tapped point; zoomed → back to fit (Photos behaviour). */
export function doubleTapView(current: number, tap: Point): PeekView {
  return isZoomed(current) ? FIT_VIEW : { zoom: TAP_ZOOM, center: { x: clamp(tap.x, 0, 1), y: clamp(tap.y, 0, 1) } };
}

type Param = string | string[] | undefined;
const first = (p: Param) => (Array.isArray(p) ? p[0] : p);

/**
 * Optional route params `/pc-screen?zoom=2.5&x=0.4&y=0.45` — open zoomed in on a spot (x/y are fractions of the
 * screenshot). Bad values are ignored, never thrown on.
 */
export function parseViewParams(params: { zoom?: Param; x?: Param; y?: Param }): PeekView | null {
  const zoom = Number(first(params.zoom));
  if (!first(params.zoom) || !Number.isFinite(zoom) || zoom <= 0) return null;
  const frac = (p: Param) => {
    const v = Number(first(p));
    return first(p) !== undefined && first(p) !== '' && Number.isFinite(v) ? clamp(v, 0, 1) : 0.5;
  };
  return { zoom: clampZoom(zoom), center: { x: frac(params.x), y: frac(params.y) } };
}

/** Next attempt after `failures` failed frames in a row: 5 s, 10 s, 20 s, then every 30 s. */
export function retryDelay(failures: number, baseMs: number): number {
  if (failures <= 0) return baseMs;
  return Math.min(30_000, baseMs * 2 ** (failures - 1));
}

export type ChipTone = 'green' | 'amber' | 'grey';

export interface FrameState {
  /** Phone time the shown frame arrived; null before the first one. */
  loadedAt: number | null;
  /** The last request failed. */
  failed: boolean;
  /** Live refresh switched on. */
  live: boolean;
}

/** The top chip: "● Live · 5s ago" / "● Paused · 12s ago" / "● Not updating · 40s ago" / "Connecting…". */
export function peekChip(state: FrameState, now: number): { text: string; tone: ChipTone } {
  if (state.loadedAt === null) return state.failed ? { text: 'Unavailable', tone: 'amber' } : { text: 'Connecting…', tone: 'grey' };
  const ago = formatAgo(state.loadedAt, Math.max(now, state.loadedAt));
  if (state.failed) return { text: `Not updating · ${ago}`, tone: 'amber' };
  return state.live ? { text: `Live · ${ago}`, tone: 'green' } : { text: `Paused · ${ago}`, tone: 'grey' };
}

/**
 * VoiceOver label of the picture. No age in it — that would change every second and re-render the zoomable frame;
 * the status chip right above it (a live region) speaks "Live · 5s ago".
 */
export function frameLabel(state: FrameState, pcName?: string | null): string {
  const pc = pcName || 'PC';
  if (state.loadedAt === null) return state.failed ? `${pc} screen unavailable` : `${pc} screen, loading`;
  if (state.failed) return `${pc} screen, not updating`;
  return `${pc} screen, ${state.live ? 'live' : 'paused'}`;
}

/** Why the latest frame failed — picks the "Screen unavailable" wording. */
export type PeekFailure = 'locked' | 'busy' | 'unpaired' | 'capture' | 'timeout' | 'unknown';

/**
 * expo-image's onError text carries the HTTP status (iOS: "…invalid response status code 409"). Server codes:
 * 409 screen_unavailable (locked/asleep), 429 screen_busy, 500 screen_capture_failed; 401 = this phone was unpaired.
 */
export function frameFailure(text: unknown): PeekFailure {
  const t = typeof text === 'string' ? text : text instanceof Error ? text.message : '';
  if (/\b409\b/.test(t)) return 'locked';
  if (/\b429\b/.test(t)) return 'busy';
  if (/\b401\b/.test(t)) return 'unpaired';
  if (/\b5\d\d\b/.test(t)) return 'capture';
  // SDWebImage's own 15 s download timeout fires before our 30 s fallback: NSURLErrorTimedOut "The request timed out."
  if (/timed out/i.test(t)) return 'timeout';
  return 'unknown';
}

/** Body text of "Screen unavailable" (before the first frame). `live` → it keeps retrying on its own. */
export function unavailableMessage(reason: PeekFailure, pcName: string | null | undefined, opts: { offline: boolean; live: boolean }): string {
  const text = unavailableText(reason, pcName || 'your PC', opts);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function unavailableText(reason: PeekFailure, pc: string, opts: { offline: boolean; live: boolean }): string {
  if (opts.offline) return `Can’t reach ${pc}. Make sure it’s on and Tailscale is connected.`;
  if (reason === 'unpaired') return 'This phone is no longer paired. Pair it again to continue.';
  const retry = opts.live ? ' Trying again…' : '';
  switch (reason) {
    case 'locked':
      return `${pc} may be locked or asleep.${retry}`;
    case 'busy':
      return `${pc} is busy taking another screenshot.${retry}`;
    case 'capture':
      return `${pc} couldn’t capture the screen.${retry}`;
    case 'timeout':
      return `${pc} took too long to send the screen.${retry}`;
    default:
      return `Couldn’t load ${pc}’s screen.${retry}`;
  }
}

/** Largest Dynamic Type scale the Peek chrome text follows (it sits in fixed-height glass chips/bar) — app-wide value. */
export { CHROME_MAX_SCALE };
/** Bottom bar (pt): what doesn't scale (button paddings/icons/gaps 166, bar padding 16, screen margins 32)… */
const BAR_FIXED = 166 + 16 + 32;
/** …and the Refresh / "Live · 5s" / Save titles at 1× (measured ~168) plus a little slack. */
const BAR_TEXT = 174;

/** True when the bar's titles can't fit the window width at this text size → Refresh/Save show icons only. */
export function barCompact(width: number, fontScale: number): boolean {
  return BAR_FIXED + BAR_TEXT * Math.min(Math.max(fontScale, 1), CHROME_MAX_SCALE) > width;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "LAPTOP-screen-2026-12-18-094105.jpg" (local time; safe characters only). */
export function saveFileName(pcName: string | null | undefined, date: Date): string {
  const pc = (pcName || 'PC').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'PC';
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `${pc}-screen-${day}-${time}.jpg`;
}

/**
 * expo-file-system rejects a non-2xx download with a message that contains the status code.
 * 409 = screen locked/asleep (server `screen_unavailable`), 429 = a capture is already running, 401 = unpaired.
 */
export function saveErrorMessage(error: unknown, pcName?: string | null): string {
  const pc = pcName || 'your PC';
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/\b409\b/.test(text)) return `${pc}’s screen is locked or asleep.`;
  if (/\b429\b/.test(text)) return `${pc} is busy taking another screenshot. Try again in a moment.`;
  if (/\b401\b/.test(text)) return 'This phone is no longer paired. Pair it again to continue.';
  if (/\b5\d\d\b/.test(text)) return `${pc} couldn’t capture the screen.`;
  return `Couldn’t download the screenshot from ${pc}. Check that it’s on and Tailscale is connected.`;
}
