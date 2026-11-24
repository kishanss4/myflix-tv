// Soak test: drives the TV app pipeline (tvsim) with remote keys + phone actions for N minutes,
// checking invariants after every step.   node tools/soak.mjs [minutes=8] [outDir=tests/soak]
import { launch } from './tvsim.mjs';
import fs from 'node:fs';

const MINUTES = +(process.argv[2] || 8);
const OUT = process.argv[3] || 'tests/soak';
fs.mkdirSync(OUT, { recursive: true });
let seed = 20261124;
const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const QUERIES = ['batman', 'avengers', 'pushpa', 'friends', 'inception', 'money heist', 'stranger things', 'dune', 'jawan', 'breaking bad'];
const SHOWS = [{ id: 1399, s: 1, e: 2 }, { id: 1396, s: 1, e: 1 }, { id: 66732, s: 1, e: 3 }, { id: 71446, s: 1, e: 1 }];
const KNOWN_SITE_ERRORS = /reading 'querySelector'|setting 'innerHTML'|initTimeHeader/;

const tv = await launch();
const p = tv.page;
const errors = [];
p.on('pageerror', e => { if (!KNOWN_SITE_ERRORS.test(e.message)) errors.push(e.message.slice(0, 160)); });

const stats = { cycles: {}, steps: 0, failures: [], unavailable: 0, plays: 0, heap: [] };
const t0 = Date.now();
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
let shotN = 0;

function fail(cycle, msg) {
  stats.failures.push({ t: elapsed(), cycle, msg });
  console.log(`  ✗ [${elapsed()}] ${cycle}: ${msg}`);
}
async function st() { return JSON.parse(await p.evaluate(() => window.__tv ? window.__tv.state() : '{}')); }
async function check(cycle, what) {
  stats.steps++;
  const s = await st();
  const url = p.url();
  if (!url.startsWith('https://netout.pages.dev/')) fail(cycle, `left the site: ${url} (${what})`);
  if (tv.log.popups > 0) fail(cycle, `popup opened (${what})`);
  if (!s.player) {
    const f = await p.evaluate(() => {
      const c = window.__tv._debug.current();
      const ring = document.querySelector('.tv-ring');
      if (!c) return 'no-focus';
      const r = c.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return 'focus-offscreen';
      if (!ring || getComputedStyle(ring).opacity === '0') return 'ring-hidden';
      return 'ok';
    });
    if (f !== 'ok') {
      await p.waitForTimeout(1500); // allow the settle pass to recover
      const f2 = await p.evaluate(() => { const c = window.__tv._debug.current(); if (!c) return 'no-focus'; const r = c.getBoundingClientRect(); return (r.bottom < 0 || r.top > innerHeight) ? 'focus-offscreen' : 'ok'; });
      if (f2 !== 'ok') fail(cycle, `${f2} after ${what} (path ${s.path}${s.search})`);
    }
  }
  return s;
}
async function key(cycle, d, n = 1) { for (let i = 0; i < n; i++) { await tv.key(d, 1, 330); await check(cycle, 'key ' + d); } }
async function ok(cycle, wait = 1500) { await tv.ok(wait); return check(cycle, 'ok'); }
async function back(cycle, wait = 1500) { await tv.back(wait); return check(cycle, 'back'); }
async function toHome(cycle) {
  for (let i = 0; i < 5; i++) {
    const s = await st();
    if (s.home && !s.modal && !s.player) return true;
    await tv.back(1500);
  }
  await p.evaluate(() => window.__tv.home()); await p.waitForTimeout(2500);
  const s = await st();
  if (!s.home) fail(cycle, 'could not return home: ' + s.path + s.search);
  return s.home;
}
const pf = () => p.frames().find(f => f !== p.mainFrame() && /vidrift|vidout|rpm|vidy/.test(f.url()));
async function videoT() { const f = pf(); if (!f) return null; return f.evaluate(() => { const v = document.querySelector('video'); return v ? { t: v.currentTime, paused: v.paused } : null; }).catch(() => null); }
async function unavailable() { const f = pf(); if (!f) return false; return f.evaluate(() => /isn.t available|no working stream|under maintenance|not found \(404\)|not out yet/i.test(document.body.innerText)).catch(() => false); }

async function verifyPlayback(cycle) {
  let s;
  for (let i = 0; i < 25; i++) { s = await st(); if (s.player) break; await p.waitForTimeout(1000); }
  if (!s.player) { fail(cycle, 'player did not open'); return; }
  let v = null;
  for (let i = 0; i < 25; i++) { v = await videoT(); if (v && v.t > 1) break; if (await unavailable()) break; await p.waitForTimeout(1000); }
  if (await unavailable()) { stats.unavailable++; console.log('    (title not available on any server — site message shown)'); return; }
  if (!v || v.t <= 1) {
    const f = pf();
    const ui = f ? await f.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 90)).catch(() => '') : '';
    if (/not out yet|releases /i.test(ui)) { stats.unavailable++; console.log('    (title not released yet — player says: ' + ui.slice(0, 60) + ')'); return; }
    fail(cycle, 'video did not start ' + JSON.stringify(v) + ' title=' + s.title + ' player UI: ' + ui.slice(0, 70)); return;
  }
  stats.plays++;
  await tv.pkey('ok', 900); const a = await videoT();
  if (!a || !a.paused) fail(cycle, 'OK did not pause');
  await tv.pkey('ok', 1200); const b = await videoT();
  if (!b || b.paused) fail(cycle, 'OK did not resume');
  const before = (await videoT())?.t || 0;
  await tv.pkey('right', 900); const c = await videoT();
  if (!c || c.t < before + 7) fail(cycle, `seek +10 failed ${before}→${c && c.t}`);
  await tv.pkey('down', 900);
  const navd = await pf()?.evaluate(() => window.__tvFrame && window.__tvFrame._nav()).catch(() => null);
  if (navd !== true) fail(cycle, 'Down did not open player controls');
  await tv.pkey('right', 400); await tv.pkey('right', 400);
  await tv.back(700); // closes controls
  const s2 = await st();
  if (!s2.player) fail(cycle, 'first Back left the player instead of closing controls');
}

const cycles = {
  async browse() {
    const c = 'browse';
    await toHome(c);
    await key(c, 'down', 1 + rnd(4));
    await key(c, 'right', rnd(6));
    if (rnd(2)) { await key(c, 'up'); await key(c, 'down'); }
    const s = await ok(c, 3000);
    if (!s.modal) { fail(c, 'OK on card did not open title (' + await tv.focus() + ')'); return; }
    const f = await tv.focus();
    if (!/modal-play/.test(f)) fail(c, 'modal focus not on Play: ' + f);
    await key(c, 'down', 1 + rnd(3));
    await back(c, 1800);
    const s2 = await st();
    if (s2.modal) fail(c, 'Back did not close the title modal');
  },
  async play() {
    const c = 'play';
    await toHome(c);
    await key(c, 'down', 2 + rnd(3));
    await key(c, 'right', rnd(5));
    const s = await ok(c, 3500);
    if (!s.modal) { fail(c, 'card did not open'); return; }
    await tv.ok(1000); // Play button
    await verifyPlayback(c);
    await tv.back(2500);
    const s3 = await st();
    if (s3.player) { await tv.back(2500); if ((await st()).player) fail(c, 'Back did not exit the player'); }
    await back(c, 1800);
  },
  async search() {
    const c = 'search';
    const q = QUERIES[rnd(QUERIES.length)];
    await p.evaluate(q => window.__tv.search(q), q); await p.waitForTimeout(4500);
    const s = await check(c, 'search ' + q);
    if (s.path !== '/search') { fail(c, 'search page not shown: ' + s.path); return; }
    const f = await tv.focus();
    if (!/search-result-item|result-item/.test(f)) fail(c, 'search focus not on a result: ' + f);
    await key(c, 'right', rnd(4)); await key(c, 'down', rnd(2));
    const s2 = await ok(c, 3500);
    if (!s2.modal) fail(c, 'result did not open');
    await back(c, 1800); await back(c, 1800);
  },
  async phone() {
    const c = 'phone';
    const sh = SHOWS[rnd(SHOWS.length)];
    await p.evaluate(o => window.__tv.open({ type: 'tv', id: o.id, play: true, season: o.s, episode: o.e }), sh);
    await p.waitForTimeout(3000);
    await verifyPlayback(c);
    await tv.back(2500);
    if ((await st()).player) await tv.back(2500);
    await back(c, 1800);
  },
  async keyboard() {
    const c = 'keyboard';
    await toHome(c);
    for (let i = 0; i < 8; i++) { if (/header-nav-link|nav-|tmdb-toggle-btn|tmdb-search/.test(await tv.focus())) break; await tv.key('up', 1, 300); }
    for (let i = 0; i < 14; i++) { if (/tmdb-toggle-btn|tmdb-search/.test(await tv.focus())) break; await tv.key('right', 1, 250); }
    const f0 = await tv.focus();
    await tv.ok(1300);
    if (!(await st()).keyboard) { fail(c, 'TV keyboard did not open (focus was ' + f0 + ', path ' + (await st()).path + ')'); return; }
    const word = QUERIES[rnd(QUERIES.length)].split(' ')[0].slice(0, 4);
    const pos = k => p.evaluate(k => { const e = [...document.querySelectorAll('.tv-kbd-key')].find(x => x.dataset.k === k); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, k);
    const curK = () => p.evaluate(() => { const e = document.querySelector('.tv-kbd-key.on'); const r = e.getBoundingClientRect(); return { k: e.dataset.k, x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    for (const ch of [...word, 'done']) {
      for (let i = 0; i < 20; i++) {
        const cpos = await curK(); if (cpos.k === ch) break;
        const t = await pos(ch), dx = t.x - cpos.x, dy = t.y - cpos.y;
        await tv.key(Math.abs(dy) > 10 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left'), 1, 50);
      }
      await tv.ok(150);
    }
    await p.waitForTimeout(3000);
    const s = await check(c, 'typed ' + word);
    if (s.keyboard) fail(c, 'keyboard still open after Search');
    if (s.path !== '/search') fail(c, 'not on results after typing "' + word + '": ' + s.path);
    await back(c, 1500);
  },
  async phonePlayer() {
    const c = 'phonePlayer';
    const sh = SHOWS[rnd(SHOWS.length)];
    const mark = tv.log.native.length; // only playback info sent after this open counts
    await p.evaluate(o => window.__tv.open({ type: 'tv', id: o.id, play: true, season: o.s, episode: o.e }), sh);
    let info = null;
    for (let i = 0; i < 25; i++) {
      await p.waitForTimeout(1000);
      const m = tv.log.native.slice(mark).reverse().find(x => x[0] === 'player');
      info = m ? JSON.parse(m[1]) : null;
      if (info && info.t > 1 && (await st()).player) break;
    }
    if (!info || !(await st()).player) { if (await unavailable()) { stats.unavailable++; return; } fail(c, 'player not running'); return; }
    const o = await tv.playerCmd({ action: 'options' });
    if (!o.ok || !(o.groups || []).length) fail(c, 'phone could not read player options: ' + (o.error || 'no groups'));
    const t1 = await tv.playerCmd({ action: 'toggle' });
    if (!t1.info || !t1.info.paused) fail(c, 'phone pause failed');
    const t2 = await tv.playerCmd({ action: 'toggle' });
    if (!t2.info || t2.info.paused) fail(c, 'phone resume failed');
    const sk = await tv.playerCmd({ action: 'seekTo', to: 300 });
    if (!sk.info || Math.abs(sk.info.t - 300) > 5) fail(c, 'phone seek failed ' + JSON.stringify(sk.info));
    stats.plays++;
    await tv.back(2500);
    if ((await st()).player) await tv.back(2500);
    await back(c, 1800);
  },
  async header() {
    const c = 'header';
    await toHome(c);
    await key(c, 'up', 4);
    await key(c, 'right', 1 + rnd(3));
    await ok(c, 3500);
    await key(c, 'down', 2);
    await key(c, 'right', 2);
    await back(c, 1800);
  },
};

await tv.goto('/home');
await p.waitForTimeout(6000);
console.log(`soak test for ${MINUTES} min`);
const order = ['browse', 'play', 'search', 'phone', 'header', 'keyboard', 'phonePlayer'];
let i = 0;
while (Date.now() - t0 < MINUTES * 60000) {
  const name = i < order.length ? order[i] : order[rnd(order.length)];
  i++;
  const ct = Date.now();
  const failsBefore = stats.failures.length;
  try { await cycles[name](); } catch (e) { fail(name, 'exception: ' + e.message.slice(0, 120)); }
  stats.cycles[name] = (stats.cycles[name] || 0) + 1;
  const heap = await p.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0).catch(() => 0);
  stats.heap.push(heap);
  console.log(`[${elapsed()}] ${name.padEnd(7)} ${stats.failures.length === failsBefore ? '✓' : '✗'}  ${((Date.now() - ct) / 1000).toFixed(1)}s  heap ${heap}MB`);
  if (shotN < 12 && rnd(3) === 0) await tv.shot(OUT, `soak_${String(++shotN).padStart(2, '0')}_${name}`);
}
stats.durationMin = +((Date.now() - t0) / 60000).toFixed(2);
stats.pageErrors = errors;
stats.blockedRequests = tv.log.blockedReq;
stats.popupWindowsOpened = tv.log.popups;
stats.nativePopupBlocks = tv.log.native.filter(x => x[0] === 'blocked').length;
fs.writeFileSync(`${OUT}/soak_report.json`, JSON.stringify(stats, null, 2));
console.log('\nSUMMARY', JSON.stringify({ ...stats, heap: `${stats.heap[0]}→${stats.heap[stats.heap.length - 1]}MB (max ${Math.max(...stats.heap)})` }, null, 1));
await tv.browser.close();
