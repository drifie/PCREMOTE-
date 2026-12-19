/** react-query keys + timings for the PC section. */
export const pcKeys = {
  all: ['pc'] as const,
  status: ['pc', 'status'] as const,
  actions: ['pc', 'actions'] as const,
  clipboard: ['pc', 'clipboard'] as const,
};

/** Poll intervals while the PC tab is focused and the app is in the foreground. */
export const POLL = {
  /** GET /api/pc/status (the server caches its snapshot ~2 s). */
  statusMs: 5_000,
  /** Screen preview hero (blueprint: ~10 s). */
  screenMs: 10_000,
  /** PC clipboard — copies made on the PC send no event, so check now and then. */
  clipboardMs: 15_000,
  /** Screen Peek: the next frame is requested this long after the previous one arrived ("Live · 5s"). */
  peekMs: 5_000,
} as const;

/** Screenshot width for the hero (blueprint). */
export const PREVIEW_MAX_WIDTH = 800;

/** Screen Peek frames: sharp enough to read code when zoomed in (the server only ever downscales). */
export const PEEK_MAX_WIDTH = 2560;
export const PEEK_QUALITY = 70;
/** "Save" takes a fresh capture at the PC's full resolution. */
export const SAVE_MAX_WIDTH = 7680;
export const SAVE_QUALITY = 90;
