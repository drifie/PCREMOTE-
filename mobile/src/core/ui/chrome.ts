/** Shared constants for the floating nav chrome (headers, pills). */
import { layout } from '@/shared/tokens';

/**
 * Distance from the screen edge to a circular nav button, used by every header (TopBar, sheet headers, chat, pairing,
 * Screen Peek) so circle buttons line up on both sides of every screen.
 */
export const NAV_INSET = layout.side - 4;

/**
 * Dynamic Type cap for text inside fixed-size chrome (pills, nav titles, segmented controls). Body text scales freely;
 * chrome text stops growing here so it isn't clipped by its glass container.
 */
export const CHROME_MAX_SCALE = 1.3;
