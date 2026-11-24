// Stall recovery: cut the stream's CDN mid-playback, force a stall, check the app recovers and resumes by itself.
import { launch } from './tvsim.mjs';
const unreachable = [];
const tv = await launch({ unreachable }); const p = tv.page;
await tv.goto('/home'); await p.waitForTimeout(5000);
await p.evaluate(() => window.__tv.open({ type: 'movie', id: 1300968, play: true })); await p.waitForTimeout(15000);
const frame = () => p.frames().find(fr => /vidrift|vidout/.test(fr.url()));
const vstate = async () => { const f = frame(); if (!f) return { frame: 'none' }; return f.evaluate(() => { const v = document.querySelector('video'); const o = document.querySelector('.tv-osd'); return v ? { t: +v.currentTime.toFixed(1), paused: v.paused, rs: v.readyState, osd: o && o.classList.contains('on') ? o.textContent : '' } : { video: 'none' }; }).catch(e => ({ err: e.message.slice(0, 40) })); };
let s = await vstate(); console.log('playing:', JSON.stringify(s));
const jumpTo = s.t + 240;
unreachable.push('milkyway.cymru');
await frame().evaluate(t => { document.querySelector('video').currentTime = t; }, jumpTo);
console.log(`CDN cut, jumped to ${jumpTo.toFixed(0)}s (not buffered) → video must stall`);
const t0 = Date.now();
for (let i = 0; i < 24; i++) {
  await p.waitForTimeout(2000);
  const sec = (Date.now() - t0) / 1000;
  if (sec > 17 && unreachable.length) { unreachable.length = 0; console.log(`  [${sec.toFixed(0)}s] CDN back online`); }
  s = await vstate();
  console.log(`  [${sec.toFixed(0).padStart(2)}s] ${JSON.stringify(s)}  frameURL=${(frame() ? frame().url() : '').slice(0, 45)}`);
}
console.log('final:', JSON.stringify(await vstate()), '| expected to be playing near', jumpTo.toFixed(0) + 's');
await tv.browser.close();
