/**
 * Text-safe variants of the red and accent tokens. colors.red / colors.accent (#DC2626 / #0066FF) are 4.43:1 on the
 * canvas and ~4.05:1 on the fill — fine for icons, fills and dots, just under the 4.5:1 rule for TEXT.
 * Use these for words only (errors, "Not sent", links on the canvas); keep colors.red / colors.accent for glyphs and fills.
 */
export const TEXT_COLORS = {
  /** 5.26:1 on canvas, 4.81:1 on fill, 5.74:1 on white. */
  red: '#C81E1E',
  /** 5.24:1 on canvas, 4.79:1 on fill, 5.72:1 on white — same cobalt hue, one step darker. */
  accent: '#005CE6',
} as const;
