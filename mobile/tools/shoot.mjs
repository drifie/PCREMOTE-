// Screenshot app routes at iPhone size (402x874 pt, 3x) from the mock-mode web build in dist/.
// Usage: node tools/shoot.mjs <route>=<name> [<route>=<name> ...]   (leading slash optional — Git Bash mangles it)
//   e.g. node tools/shoot.mjs claude=sessions claude/abc=chat settings/notifications=notif
// Options: --dist=<dir> (default dist)  --out=<dir> (default screenshots) — use your own when agents run in parallel.
//          --wait=<ms> extra settle time after load (default 1500).
// Output: <out>/<name>.png. Run the web export first. Starts and stops its own static server and headless Chrome.
//
// Uses the Chrome DevTools Protocol (local only, 127.0.0.1) to emulate the exact 402x874 viewport: headless Chrome
// clamps --window-size widths below ~500 px, which made pages lay out wider than an iPhone.
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const flag = (n, d) => (process.argv.find((a) => a.startsWith(`--${n}=`)) ?? `=${d}`).split('=')[1];
const DIST = resolve(flag('dist', 'dist'));
const OUT = resolve(flag('out', 'screenshots'));
const SETTLE = Number(flag('wait', '1500')) || 1500;
const VIEW = { width: 402, height: 874, deviceScaleFactor: 3, mobile: true };
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
if (!existsSync(join(DIST, 'index.html'))) { console.error(`${DIST} missing — run: node tools/export-web.mjs <dir>`); process.exit(1); }
if (!CHROME) { console.error('Chrome/Edge not found'); process.exit(1); }
const jobs = process.argv.slice(2).filter((a) => !a.startsWith('--')).map((a) => {
  const i = a.lastIndexOf('=');
  let route = a.slice(0, i).replace(/\\/g, '/');
  const git = route.search(/\/Git\//i); // undo MSYS path conversion: C:/Program Files/Git/claude -> /claude
  if (/^[A-Za-z]:\//.test(route) && git >= 0) route = route.slice(git + 4);
  if (!route.startsWith('/')) route = `/${route}`;
  return { route, name: a.slice(i + 1) };
});
if (!jobs.length || jobs.some((j) => !j.route.startsWith('/') || !/^[\w.-]+$/.test(j.name))) {
  console.error('usage: node tools/shoot.mjs /route=name ...'); process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = resolve(join(DIST, url));
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html'); // SPA fallback
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
// Best-effort sweep of profiles left by older crashed runs (only ones >2 h old, so a parallel run's live profile is never touched).
for (const d of readdirSync(tmpdir())) {
  if (!d.startsWith('shoot-')) continue;
  try { const p = join(tmpdir(), d); if (Date.now() - statSync(p).mtimeMs > 2 * 3600e3) rmSync(p, { recursive: true, force: true }); } catch { /* in use or gone */ }
}
const profile = mkdtempSync(join(tmpdir(), 'shoot-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- headless Chrome with a local DevTools port (written to <profile>/DevToolsActivePort) ---
const chrome = spawn(CHROME, ['--headless=new', '--hide-scrollbars', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });

let failed = 0;
try {
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150 && !existsSync(portFile); i++) await sleep(100);
  if (!existsSync(portFile)) throw new Error('Chrome did not start');
  const [devPort, browserPath] = readFileSync(portFile, 'utf8').trim().split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${devPort}${browserPath}`);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
  let nextId = 0;
  const pending = new Map();
  const waiters = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { ok, bad } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) bad(new Error(msg.error.message)); else ok(msg.result);
    } else if (msg.method) {
      for (const w of [...waiters]) if (w.method === msg.method && w.sessionId === msg.sessionId) { waiters.splice(waiters.indexOf(w), 1); w.ok(msg.params); }
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, bad) => {
    const id = ++nextId;
    pending.set(id, { ok, bad });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const once = (method, sessionId, timeout = 30000) => new Promise((ok) => {
    const w = { method, sessionId, ok };
    waiters.push(w);
    setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); ok(null); } }, timeout);
  });

  for (const { route, name } of jobs) {
    const out = join(OUT, `${name}.png`);
    rmSync(out, { force: true });
    try {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', VIEW, sessionId);
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
      const loaded = once('Page.loadEventFired', sessionId);
      await send('Page.navigate', { url: `http://127.0.0.1:${port}${route}` }, sessionId);
      await loaded;
      await send('Runtime.evaluate', { expression: 'document.fonts ? document.fonts.ready.then(() => true) : true', awaitPromise: true }, sessionId);
      await sleep(SETTLE);
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
      writeFileSync(out, Buffer.from(data, 'base64'));
      await send('Target.closeTarget', { targetId });
      console.log(`shot ${route} -> ${out}`);
    } catch (err) {
      failed++;
      console.log(`FAILED ${route}: ${err.message}`);
    }
  }
  // Close Chrome through CDP so it shuts down its child processes and releases the profile (kill() only ends the parent).
  await Promise.race([send('Browser.close').catch(() => {}), sleep(3000)]);
  ws.close();
} catch (err) {
  failed = jobs.length;
  console.error(`FAILED: ${err.message}`);
} finally {
  server.close();
  const exited = () => new Promise((r) => {
    if (chrome.exitCode !== null || chrome.signalCode !== null) return r();
    const t = setTimeout(r, 5000);
    chrome.once('exit', () => { clearTimeout(t); r(); });
  });
  await exited();
  if (chrome.exitCode === null && chrome.signalCode === null) { chrome.kill(); await exited(); }
  // Cleanup must never change the result: the screenshots are already written.
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (err) {
    console.warn(`warning: could not remove temp profile ${profile} (${err.code ?? err.message}) — safe to delete later`);
  }
}
process.exit(failed ? 1 : 0);
