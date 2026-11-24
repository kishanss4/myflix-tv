// Smoothness benchmark: original site vs the app pipeline, same actions, CPU throttled 4x (≈ TV box).
import { chromium } from 'playwright';
import { launch } from './tvsim.mjs';
const THROTTLE = +(process.argv[2] || 4);

const FRAME_PROBE = () => {
  window.__frames = []; window.__long = [];
  let last = performance.now();
  (function f(t) { window.__frames.push(t - last); last = t; requestAnimationFrame(f); })(performance.now());
  try { new PerformanceObserver(l => l.getEntries().forEach(e => window.__long.push(e.duration))).observe({ type: 'longtask', buffered: false }); } catch (e) {}
};
async function measure(page, label, fn) {
  await page.evaluate(() => { window.__frames = []; window.__long = []; });
  const t0 = Date.now();
  await fn();
  const d = await page.evaluate(() => ({ f: window.__frames.slice(1), l: window.__long }));
  const f = d.f.filter(x => x < 2000);
  const janky = f.filter(x => x > 50).length, dropped = f.reduce((a, x) => a + Math.max(0, Math.round(x / 16.7) - 1), 0);
  const avgFps = f.length / ((Date.now() - t0) / 1000);
  const longMs = d.l.reduce((a, x) => a + x, 0);
  return { label, fps: +avgFps.toFixed(1), janky, dropped, longTasks: d.l.length, longMs: Math.round(longMs), worst: Math.round(Math.max(0, ...d.l)) };
}
async function actions(page, viaKeys) {
  const out = [];
  out.push(await measure(page, 'scroll down rows', async () => {
    if (viaKeys) { for (let i = 0; i < 8; i++) { await page.evaluate(() => window.__tv.key('down', false)); await page.waitForTimeout(450); } }
    else { for (let i = 0; i < 8; i++) { await page.evaluate(() => window.scrollBy({ top: 300, behavior: 'smooth' })); await page.waitForTimeout(450); } }
  }));
  out.push(await measure(page, 'scroll a row sideways', async () => {
    if (viaKeys) { for (let i = 0; i < 8; i++) { await page.evaluate(() => window.__tv.key('right', false)); await page.waitForTimeout(350); } }
    else { for (let i = 0; i < 8; i++) { await page.evaluate(() => { const r = [...document.querySelectorAll('.cards-container')].find(c => { const b = c.getBoundingClientRect(); return b.top > 80 && b.bottom < innerHeight; }); if (r) r.scrollBy({ left: 260, behavior: 'smooth' }); }); await page.waitForTimeout(350); } }
  }));
  out.push(await measure(page, 'open + close title', async () => {
    await page.evaluate(() => window.openModal(1300968, 'movie')); await page.waitForTimeout(4500);
    await page.evaluate(() => history.back()); await page.waitForTimeout(1500);
  }));
  return out;
}
async function cdpThrottle(page) { const c = await page.context().newCDPSession(page); await c.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE }); return c; }

// ---- A: original site (as the TV browser loads it) ----
const browser = await chromium.launch({ channel: 'chrome' });
const ctxA = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
await ctxA.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => /display-mode/.test(q) ? Object.defineProperty(mm('all'), 'matches', { value: true }) : mm(q); });
const pa = await ctxA.newPage();
let bytesA = 0, imgA = 0;
pa.on('response', async r => { if (r.request().resourceType() === 'image') { imgA++; const l = +(r.headers()['content-length'] || 0); bytesA += l; } });
await pa.addInitScript(FRAME_PROBE);
await pa.goto('https://netout.pages.dev/home', { waitUntil: 'domcontentloaded' });
await pa.waitForTimeout(4000); await pa.click('button.select-prof-btn.user-one').catch(() => {}); await pa.waitForTimeout(5000);
await cdpThrottle(pa);
const resA = await actions(pa, false);
await browser.close();

// ---- B: the app pipeline ----
const tv = await launch();
const pb = tv.page;
let bytesB = 0, imgB = 0;
pb.on('response', async r => { if (r.request().resourceType() === 'image') { imgB++; bytesB += +(r.headers()['content-length'] || 0); } });
await pb.addInitScript(FRAME_PROBE);
await tv.goto('/home'); await pb.waitForTimeout(9000);
await cdpThrottle(pb);
const keyTimes = [];
const resB = await actions(pb, true);
for (let i = 0; i < 12; i++) keyTimes.push(await pb.evaluate(d => { const t = performance.now(); window.__tv.key(d, false); return performance.now() - t; }, i % 2 ? 'right' : 'left'));
await tv.browser.close();

const pad = s => String(s).padEnd(22);
console.log(`CPU throttled ${THROTTLE}x\n` + pad('action') + pad('ORIGINAL SITE') + 'APP');
for (let i = 0; i < resA.length; i++) {
  const a = resA[i], b = resB[i];
  console.log(pad(a.label) + pad(`${a.fps}fps jank:${a.janky} drop:${a.dropped}`) + `${b.fps}fps jank:${b.janky} drop:${b.dropped}`);
  console.log(pad('  main-thread freezes') + pad(`${a.longTasks} (${a.longMs}ms, worst ${a.worst})`) + `${b.longTasks} (${b.longMs}ms, worst ${b.worst})`);
}
console.log(pad('images (count/bytes)') + pad(`${imgA} / ${(bytesA / 1048576).toFixed(1)}MB`) + `${imgB} / ${(bytesB / 1048576).toFixed(1)}MB`);
keyTimes.sort((x, y) => x - y);
console.log(`remote key handling (4x slower CPU): median ${keyTimes[6].toFixed(1)}ms, worst ${keyTimes[11].toFixed(1)}ms`);
