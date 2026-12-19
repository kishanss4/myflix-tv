// Player check with the remote: plays one film and drives it the way MainActivity does.
//   SITE_CONFIG=configs/<site>.yaml node tools/scenario_playback.mjs [path of a film page]
import { launch, CONFIG } from './tvsim.mjs';
const path = process.argv[2] || CONFIG.play.entry.movie.replace('{id}', '1318447');
const tv = await launch(); const p = tv.page;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };
const video = async () => {
  for (const f of p.frames()) {
    const v = await f.evaluate(() => { const v = [...document.querySelectorAll('video')].find(x => x.duration > 600); return v ? { t: v.currentTime, paused: v.paused } : null; }).catch(() => null);
    if (v) return v;
  }
  return null;
};
const key = async k => { const r = await p.evaluate(k => window.__tv.playerKey(k), k); await p.waitForTimeout(2500); return r; };

console.log(`== ${CONFIG.host} playback`);
await tv.goto(); await p.waitForTimeout(3000); // so BACK has somewhere to return to
await tv.goto(path); await p.waitForTimeout(8000);
if (!/watch/.test(path)) await p.evaluate(() => { const b = [...document.querySelectorAll('button, a')].find(e => /^\s*(play|watch( now)?)\s*$/i.test(e.textContent) && e.getBoundingClientRect().width > 0); if (b) b.click(); });
for (let i = 0; i < 60 && !((await video())?.t > 3); i++) await p.waitForTimeout(1000);
const start = await video();
check('video plays', !!start && start.t > 3, start ? start.t.toFixed(0) + 's' : 'no film-length video');
check('app switches to player mode', (await tv.state()).player);
if (start) {
  await key('ok'); const a = await video(); check('OK pauses', a?.paused === true);
  await key('ok'); check('OK resumes', (await video())?.paused === false);
  const before = (await video()).t; await key('right'); const after = (await video()).t;
  check('right arrow seeks forward', after - before > 9, `${before.toFixed(0)}s -> ${after.toFixed(0)}s`);
  const reply = await tv.playerCmd({ action: 'info' }); check('phone gets player info', reply.ok !== false, JSON.stringify(reply).slice(0, 80));
  const url = p.url();
  for (let i = 0; i < 2 && p.url() === url; i++) { await tv.back(3000); }
  check('BACK leaves the player', p.url() !== url && !(await tv.state()).player, new URL(p.url()).pathname);
}
await tv.browser.close();
process.exit(failed ? 1 : 0);
