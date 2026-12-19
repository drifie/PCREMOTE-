// Render the PC Remote app icon (the same drawing as src/core/ui/AppIcon.tsx) into the native asset files:
//   assets/brand/icon.png                   1024x1024 opaque, full bleed (iOS masks the corners)
//   assets/brand/splash-icon.png           the raised tile with its shadow, transparent (app.json imageWidth 144)
//   assets/brand/favicon.png               48x48 rounded tile, transparent
//   assets/brand/android-icon-foreground.png / -monochrome.png   glyph only, inside the adaptive-icon safe zone
// Usage: node tools/render-icons.mjs        (local headless Chrome/Edge, file:// only — no network)
// Keep the fractions below in sync with AppIcon.tsx when the icon changes.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
if (!CHROME) { console.error('Chrome/Edge not found'); process.exit(1); }
// New files in their own folder (the Expo template images in assets/images stay untouched).
const OUT = resolve('assets/brand');

const TILE = '#FCFBF9';
const INK = '#1C1F24';
const SCREEN = '#2B3038';
const ACCENT = '#0066FF';
const WHITE = '#FFFFFF';

/** The glyph (monitor + stand + phone) for a tile of `size` px, as absolutely positioned divs. */
function glyph(size, mono = false) {
  const s = (f) => `${Math.round(size * f * 10) / 10}px`;
  const ink = mono ? '#000' : INK;
  const box = (l, t, w, h, r, bg, extra = '') => `<div style="position:absolute;left:${s(l)};top:${s(t)};width:${s(w)};height:${s(h)};border-radius:${s(r)};background:${bg};${extra}"></div>`;
  const inset = (f) => s(f);
  return [
    // monitor: bezel + screen
    box(0.17, 0.25, 0.54, 0.37, 0.05, ink),
    `<div style="position:absolute;left:calc(${s(0.17)} + ${inset(0.028)});top:calc(${s(0.25)} + ${inset(0.028)});width:calc(${s(0.54)} - 2*${inset(0.028)});height:calc(${s(0.37)} - 2*${inset(0.028)});border-radius:${s(0.025)};background:${mono ? '#000' : SCREEN}"></div>`,
    // stand: neck + foot
    box(0.41, 0.62, 0.06, 0.075, 0, ink),
    box(0.32, 0.69, 0.24, 0.035, 0.02, ink),
    // phone in front, with the white rim that separates it from the monitor
    box(0.56, 0.38, 0.25, 0.41, 0.07, ink, `box-sizing:border-box;border:${s(0.02)} solid ${mono ? 'transparent' : WHITE};padding:${s(0.032)};display:flex`).replace(
      '></div>',
      `><div style="flex:1;border-radius:${s(0.04)};background:${mono ? '#000' : ACCENT}"></div></div>`,
    ),
  ].join('');
}

function tile(size, { radius = 0.25, shadow = true, border = true } = {}) {
  const sh = shadow ? `box-shadow:0 ${size * 0.05}px ${size * 0.14}px rgba(40,36,30,0.16);` : '';
  const bd = border ? 'border:1px solid rgba(40,36,30,0.06);box-sizing:border-box;' : '';
  return `<div style="position:relative;width:${size}px;height:${size}px;border-radius:${size * radius}px;background:linear-gradient(180deg,#FFFFFF 0%,${TILE} 55%,#F3F1EC 100%);${sh}${bd}">${glyph(size)}</div>`;
}

const page = (w, h, body, bg = 'transparent') =>
  `<!doctype html><html><head><style>html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:${bg}}
  .c{width:${w}px;height:${h}px;display:flex;align-items:center;justify-content:center}</style></head><body><div class="c">${body}</div></body></html>`;

const jobs = [
  // App Store / home screen icon: opaque, square, full bleed.
  { file: 'icon.png', w: 1024, h: 1024, bg: TILE, body: tile(1024, { radius: 0, shadow: false, border: false }) },
  // Splash: the Welcome-size tile (112 pt @3x = 336 px) with room for its shadow.
  { file: 'splash-icon.png', w: 432, h: 432, body: tile(336) },
  { file: 'favicon.png', w: 48, h: 48, body: tile(46, { shadow: false }) },
  // Android adaptive icon: glyph only, inside the 66% safe zone (background colour comes from app.json).
  { file: 'android-icon-foreground.png', w: 512, h: 512, body: `<div style="position:relative;width:340px;height:340px">${glyph(340)}</div>` },
  { file: 'android-icon-monochrome.png', w: 512, h: 512, body: `<div style="position:relative;width:340px;height:340px">${glyph(340, true)}</div>` },
];

mkdirSync(OUT, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'icons-'));
let failed = 0;
try {
  for (const j of jobs) {
    const html = join(dir, `${j.file}.html`);
    writeFileSync(html, page(j.w, j.h, j.body, j.bg));
    const out = join(OUT, j.file);
    const r = spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${join(dir, 'profile')}`, '--default-background-color=00000000',
      '--force-device-scale-factor=1', `--window-size=${j.w},${j.h}`, `--screenshot=${out}`, pathToFileURL(html).href], { stdio: 'ignore', timeout: 60_000 });
    if (r.status !== 0 || !existsSync(out)) { failed++; console.error(`failed: ${j.file}`); } else console.log(`wrote ${out}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
