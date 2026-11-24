// Long-playback memory test: how much video the player keeps buffered (behind + ahead) over time.
//   node tools/buffer_test.mjs <movie|episode> [speed=3] [wallSeconds=160]
// With TVJS=<old tv.js> it runs against an older TV layer for comparison.
import { launch } from './tvsim.mjs';
const which = process.argv[2] || 'movie', speed = +(process.argv[3] || 3), wall = +(process.argv[4] || 160);
const tv = await launch(); const p = tv.page;
await tv.goto('/home'); await p.waitForTimeout(5000);
const target = which === 'movie' ? { type: 'movie', id: +(process.env.ID || 1318447) } : { type: 'tv', id: 1399, season: 1, episode: 3 };
await p.evaluate(o => window.__tv.open({ ...o, play: true }), target); await p.waitForTimeout(14000);
const f = p.frames().find(fr => /vidout|vidrift/.test(fr.url()));
if (!f) { console.log('no player frame'); process.exit(1); }
await f.evaluate(sp => { const v = document.querySelector('video'); window.__waits = 0; v.addEventListener('waiting', () => window.__waits++); v.playbackRate = sp; }, speed);
console.log(`${process.env.TVJS ? 'OLD' : 'NEW'} tv.js | ${new URL(f.url()).host} | speed ${speed}x | hls config:`, JSON.stringify(await f.evaluate(() => window.__tvFrame && window.__tvFrame._hls ? window.__tvFrame._hls() : 'n/a').catch(() => 'n/a')));
let maxBehind = 0, maxTotal = 0;
for (let s = 0; s <= wall; s += 20) {
  const r = await f.evaluate(sp => {
    const v = document.querySelector('video'); if (v.playbackRate !== sp && !v.paused) v.playbackRate = sp;
    let tot = 0, first = null, last = null;
    for (let i = 0; i < v.buffered.length; i++) { tot += v.buffered.end(i) - v.buffered.start(i); if (first === null) first = v.buffered.start(i); last = v.buffered.end(i); }
    return { t: v.currentTime, behind: first === null ? 0 : v.currentTime - first, ahead: last === null ? 0 : last - v.currentTime, total: tot, paused: v.paused, waits: window.__waits, rs: v.readyState };
  }, speed).catch(e => ({ err: e.message.slice(0, 60) }));
  if (r.err) { console.log(r.err); break; }
  maxBehind = Math.max(maxBehind, r.behind); maxTotal = Math.max(maxTotal, r.total);
  console.log(`  wall ${String(s).padStart(3)}s  video ${(r.t / 60).toFixed(1).padStart(5)} min | kept behind ${r.behind.toFixed(0).padStart(4)}s | ahead ${r.ahead.toFixed(0).padStart(4)}s | total buffered ${r.total.toFixed(0).padStart(4)}s | stalls ${r.waits}`);
  if (s < wall) await p.waitForTimeout(20000);
}
console.log(`  → max kept behind ${maxBehind.toFixed(0)}s, max total buffered ${maxTotal.toFixed(0)}s`);
await tv.browser.close();
