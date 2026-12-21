import {
  barCompact,
  centerFromScroll,
  clampZoom,
  classifyControlGesture,
  doubleTapView,
  FIT_VIEW,
  fitSize,
  fractionFromViewport,
  frameFailure,
  frameLabel,
  isZoomed,
  MAX_ZOOM,
  parseViewParams,
  peekChip,
  retryDelay,
  saveErrorMessage,
  saveFileName,
  spokenZoom,
  TAP_ZOOM,
  unavailableMessage,
  zoomLabel,
  zoomRect,
  zoomTranslate,
} from './peek-format';

const port = { w: 402, h: 874 };
/** Every numeric field equal to 6 decimals (layout maths is floating point). */
function expectClose<T extends object>(actual: T, expected: T) {
  const a = actual as Record<string, number>;
  const e = expected as Record<string, number>;
  expect(Object.keys(a).sort()).toEqual(Object.keys(e).sort());
  for (const k of Object.keys(e)) expect(a[k]).toBeCloseTo(e[k], 6);
}
const fit = { w: 402, h: 251.25 }; // 1600×1000 frame fitted into the phone

test('zoom clamps to 1…6 and labels like the design ("1.6×")', () => {
  expect(clampZoom(0.4)).toBe(1);
  expect(clampZoom(9)).toBe(MAX_ZOOM);
  expect(clampZoom(Number.NaN)).toBe(1);
  expect(zoomLabel(1)).toBe('1×');
  expect(zoomLabel(1.62)).toBe('1.6×');
  expect(zoomLabel(2.0001)).toBe('2×');
  expect(spokenZoom(1.6)).toBe('Zoom 1.6 times');
  expect(isZoomed(1.02)).toBe(false);
  expect(isZoomed(1.2)).toBe(true);
});

test('fitSize keeps the aspect inside the viewport; unknown frame → the viewport', () => {
  expectClose(fitSize({ w: 1600, h: 1000 }, port), fit);
  expectClose(fitSize({ w: 1000, h: 4000 }, port), { w: 218.5, h: 874 });
  expect(fitSize(null, port)).toEqual(port);
  expect(fitSize({ w: 0, h: 0 }, port)).toEqual(port);
});

test('zoomTranslate: centred at fit, follows the centre when zoomed, never opens a gap', () => {
  expect(zoomTranslate(fit, port, FIT_VIEW)).toEqual({ x: 0, y: 0 });
  // 2× of a 402-wide image = 804 → may move ±201; centre 0.25 → +201 (left part visible).
  expect(zoomTranslate(fit, port, { zoom: 2, center: { x: 0.25, y: 0.5 } })).toEqual({ x: 201, y: 0 });
  // Way off the left edge → clamped to the edge.
  expect(zoomTranslate(fit, port, { zoom: 2, center: { x: 0, y: 0.5 } }).x).toBe(201);
  expect(zoomTranslate(fit, port, { zoom: 2, center: { x: 1, y: 0.5 } }).x).toBe(-201);
  // Height 251×2 = 502 < 874 → stays centred vertically whatever the centre.
  expect(zoomTranslate(fit, port, { zoom: 2, center: { x: 0.5, y: 0 } }).y).toBe(0);
  // 4× → 1005 tall: now it can move (±65.5).
  expect(zoomTranslate(fit, port, { zoom: 4, center: { x: 0.5, y: 0.45 } }).y).toBeCloseTo(50.25);
  expect(zoomTranslate(fit, port, { zoom: 4, center: { x: 0.5, y: 0.4 } }).y).toBeCloseTo(65.5);
});

test('zoomRect is a viewport-shaped window 1/zoom the size around the centre', () => {
  expectClose(zoomRect(fit, port, { zoom: 2, center: { x: 0.5, y: 0.5 } }), { x: 100.5, y: 125.625 - 218.5, width: 201, height: 437 });
  expect(zoomRect(fit, port, FIT_VIEW).width).toBe(402);
});

test('centerFromScroll turns a UIScrollView offset back into a picture fraction', () => {
  expect(centerFromScroll({ x: 0, y: 0 }, 1, fit, port)).toEqual({ x: 0.5, y: 0.5 });
  // 2× → content 804 wide; offset 201 → middle of the viewport at 402 → 0.5.
  expect(centerFromScroll({ x: 201, y: 0 }, 2, fit, port)).toEqual({ x: 0.5, y: 0.5 });
  expect(centerFromScroll({ x: 0, y: 0 }, 2, fit, port).x).toBe(0.25);
  expect(centerFromScroll({ x: 5000, y: 0 }, 2, fit, port).x).toBe(1);
});

test('double tap zooms in on the spot, and back to fit when zoomed', () => {
  expect(doubleTapView(1, { x: 0.2, y: 0.7 })).toEqual({ zoom: TAP_ZOOM, center: { x: 0.2, y: 0.7 } });
  expect(doubleTapView(1, { x: -1, y: 3 }).center).toEqual({ x: 0, y: 1 });
  expect(doubleTapView(2.4, { x: 0.2, y: 0.7 })).toEqual(FIT_VIEW);
});

test('parseViewParams accepts zoom/x/y and ignores junk', () => {
  expect(parseViewParams({})).toBeNull();
  expect(parseViewParams({ zoom: 'abc' })).toBeNull();
  expect(parseViewParams({ zoom: '-2' })).toBeNull();
  expect(parseViewParams({ zoom: '2.5', x: '0.4', y: '0.45' })).toEqual({ zoom: 2.5, center: { x: 0.4, y: 0.45 } });
  expect(parseViewParams({ zoom: ['40'], x: '7', y: 'nope' })).toEqual({ zoom: MAX_ZOOM, center: { x: 1, y: 0.5 } });
});

test('retryDelay backs off 5 → 10 → 20 → 30 s', () => {
  expect([0, 1, 2, 3, 4, 9].map((n) => retryDelay(n, 5000))).toEqual([5000, 5000, 10000, 20000, 30000, 30000]);
});

test('peekChip: connecting, live, paused, not updating, unavailable', () => {
  const t = 1_000_000;
  expect(peekChip({ loadedAt: null, failed: false, live: true }, t)).toEqual({ text: 'Connecting…', tone: 'grey' });
  expect(peekChip({ loadedAt: null, failed: true, live: true }, t)).toEqual({ text: 'Unavailable', tone: 'amber' });
  expect(peekChip({ loadedAt: t - 5000, failed: false, live: true }, t)).toEqual({ text: 'Live · 5s ago', tone: 'green' });
  expect(peekChip({ loadedAt: t - 12000, failed: false, live: false }, t)).toEqual({ text: 'Paused · 12s ago', tone: 'grey' });
  expect(peekChip({ loadedAt: t - 40000, failed: true, live: true }, t)).toEqual({ text: 'Not updating · 40s ago', tone: 'amber' });
  // A clock that went backwards never shows a negative age.
  expect(peekChip({ loadedAt: t + 3000, failed: false, live: true }, t).text).toBe('Live · just now');
});

test('frameLabel speaks the state (no ticking age — the status chip carries it)', () => {
  expect(frameLabel({ loadedAt: null, failed: false, live: true }, 'LAPTOP')).toBe('LAPTOP screen, loading');
  expect(frameLabel({ loadedAt: null, failed: true, live: true }, null)).toBe('PC screen unavailable');
  expect(frameLabel({ loadedAt: 0, failed: false, live: true }, 'LAPTOP')).toBe('LAPTOP screen, live');
  expect(frameLabel({ loadedAt: 0, failed: false, live: false }, 'LAPTOP')).toBe('LAPTOP screen, paused');
  expect(frameLabel({ loadedAt: 0, failed: true, live: true }, 'LAPTOP')).toBe('LAPTOP screen, not updating');
});

test('frameFailure reads the HTTP status out of the expo-image error text', () => {
  expect(frameFailure('Download marked as failed because of invalid response status code 409')).toBe('locked');
  expect(frameFailure('HTTP 429')).toBe('busy');
  expect(frameFailure('status code 401')).toBe('unpaired');
  expect(frameFailure('status code 500')).toBe('capture');
  expect(frameFailure('status code 503')).toBe('capture');
  expect(frameFailure(new Error('HTTP 409'))).toBe('locked');
  expect(frameFailure('The Internet connection appears to be offline.')).toBe('unknown');
  expect(frameFailure('The request timed out.')).toBe('timeout');
  expect(frameFailure(new Error('The request timed out.'))).toBe('timeout');
  expect(frameFailure(undefined)).toBe('unknown');
  expect(frameFailure('code 4090')).toBe('unknown');
});

test('barCompact: titles drop to icons when they can’t fit (big Dynamic Type or a small phone)', () => {
  expect(barCompact(402, 1)).toBe(false);
  expect(barCompact(393, 1)).toBe(false);
  expect(barCompact(402, 1.3)).toBe(true);
  expect(barCompact(402, 3)).toBe(true);
  expect(barCompact(375, 1)).toBe(true);
  expect(barCompact(440, 0.8)).toBe(false);
});

test('unavailableMessage says why, and that it keeps trying while Live is on', () => {
  const m = (r: Parameters<typeof unavailableMessage>[0], live = true, offline = false) => unavailableMessage(r, 'LAPTOP', { live, offline });
  expect(m('locked')).toBe('LAPTOP may be locked or asleep. Trying again…');
  expect(m('locked', false)).toBe('LAPTOP may be locked or asleep.');
  expect(m('busy')).toBe('LAPTOP is busy taking another screenshot. Trying again…');
  expect(m('capture')).toBe('LAPTOP couldn’t capture the screen. Trying again…');
  expect(m('timeout')).toBe('LAPTOP took too long to send the screen. Trying again…');
  expect(m('unknown')).toBe('Couldn’t load LAPTOP’s screen. Trying again…');
  expect(m('unpaired')).toBe('This phone is no longer paired. Pair it again to continue.');
  expect(m('locked', true, true)).toBe('Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.');
  expect(unavailableMessage('locked', null, { live: false, offline: false })).toBe('Your PC may be locked or asleep.');
});

test('saveFileName is dated and safe', () => {
  const d = new Date(2026, 11, 18, 9, 41, 5);
  expect(saveFileName('LAPTOP', d)).toBe('LAPTOP-screen-2026-12-18-094105.jpg');
  expect(saveFileName('My PC/../x', d)).toBe('My-PC-x-screen-2026-12-18-094105.jpg');
  expect(saveFileName(null, d)).toBe('PC-screen-2026-12-18-094105.jpg');
  expect(saveFileName('***', d)).toBe('PC-screen-2026-12-18-094105.jpg');
});

test('saveErrorMessage reads the status code out of the download error', () => {
  expect(saveErrorMessage(new Error('Unable to download file: status 409'), 'LAPTOP')).toBe('LAPTOP’s screen is locked or asleep.');
  expect(saveErrorMessage(new Error('HTTP 429'), 'LAPTOP')).toMatch(/busy/);
  expect(saveErrorMessage(new Error('response code 401'), 'LAPTOP')).toMatch(/no longer paired/);
  expect(saveErrorMessage(new Error('status 500'), 'LAPTOP')).toBe('LAPTOP couldn’t capture the screen.');
  expect(saveErrorMessage(new Error('The Internet connection appears to be offline.'), null)).toMatch(/your PC/);
  expect(saveErrorMessage('weird', 'LAPTOP')).toMatch(/Couldn’t download/);
});

test('fractionFromViewport maps touches onto the picture (fit, zoomed, clamped)', () => {
  const viewport = { w: 400, h: 800 };
  const fit = { w: 400, h: 250 }; // 1600x1000 image fitted by width, letterboxed vertically
  const atFit = { zoom: 1, center: { x: 0.5, y: 0.5 } };
  // Middle of the viewport is the middle of the picture.
  expect(fractionFromViewport({ x: 200, y: 400 }, viewport, fit, atFit)).toEqual({ x: 0.5, y: 0.5 });
  // Letterbox: the fitted picture is centred, so a touch 125pt above the middle is the top edge.
  expect(fractionFromViewport({ x: 0, y: 275 }, viewport, fit, atFit)).toEqual({ x: 0, y: 0 });
  expect(fractionFromViewport({ x: 400, y: 525 }, viewport, fit, atFit)).toEqual({ x: 1, y: 1 });
  // Touches in the margins clamp to the nearest edge, never outside.
  expect(fractionFromViewport({ x: -50, y: 1000 }, viewport, fit, atFit)).toEqual({ x: 0, y: 1 });
  // Zoomed 2.5x around (0.25, 0.75): the viewport middle is that point; offsets shrink by the zoom.
  const zoomed = { zoom: 2.5, center: { x: 0.25, y: 0.75 } };
  expect(fractionFromViewport({ x: 200, y: 400 }, viewport, fit, zoomed)).toEqual({ x: 0.25, y: 0.75 });
  const corner = fractionFromViewport({ x: 400, y: 400 }, viewport, fit, zoomed);
  expect(corner.x).toBeCloseTo(0.45);
  expect(corner.y).toBeCloseTo(0.75);
});

test('classifyControlGesture: tap / long-press / drag thresholds', () => {
  expect(classifyControlGesture({ x: 10, y: 10 }, { x: 12, y: 12 }, 120)).toBe('tap');
  expect(classifyControlGesture({ x: 10, y: 10 }, { x: 12, y: 12 }, 600)).toBe('longPress');
  expect(classifyControlGesture({ x: 10, y: 10 }, { x: 60, y: 12 }, 120)).toBe('drag');
  // A slow drag is still a drag, not a long-press.
  expect(classifyControlGesture({ x: 10, y: 10 }, { x: 60, y: 12 }, 900)).toBe('drag');
});
