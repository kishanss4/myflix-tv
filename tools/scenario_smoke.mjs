// Pass/fail check of one site config in the TV simulator. release.sh exports an APK only if it passes.
//
//   SITE_CONFIG=configs/<site>.yaml node tools/scenario_smoke.mjs [outDir]
//
// Required (exit code 1): home renders, the TV layer loads without errors, the D-pad moves,
// OK opens a title, BACK returns home. Phone-remote deep link and search only warn.
import { launch, CONFIG, HOME_PATH } from './tvsim.mjs';
import fs from 'node:fs';

const out = process.argv[2] || `tests/smoke/${CONFIG.host}`;
fs.mkdirSync(out, { recursive: true });

let failed = 0;
const check = (required, name, ok, detail = '') => {
  if (!ok && required) failed++;
  console.log(`${ok ? 'PASS' : required ? 'FAIL' : 'WARN'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  return ok;
};

const tv = await launch();
const p = tv.page;
const errors = [];
p.on('pageerror', e => { if ((e.stack || '').includes('__tvapp__')) errors.push(e.message.slice(0, 160)); });

const posters = () => p.evaluate(() => [...document.images].filter(i => i.naturalWidth > 60 && i.getBoundingClientRect().width > 60).length);
const where = () => { const u = new URL(p.url()); return u.pathname + u.search; };
const focusHasImage = () => p.evaluate(() => { const c = window.__tv._debug.current(); return !!(c && c.querySelector('img') && c.getBoundingClientRect().width < 600); });
const waitFor = async (fn, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn().catch(() => false)) return true; await p.waitForTimeout(500); } return false; };
const dialogOpen = () => p.evaluate(() => [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].some(d => d.getBoundingClientRect().width > 100 && getComputedStyle(d).visibility !== 'hidden'));
// Site notices pop up over the home page; close them with OK, as someone with a remote would.
const home = async () => {
  await tv.goto(); await waitFor(async () => (await posters()) >= 6); await p.waitForTimeout(3000);
  for (let i = 0; i < 3 && await dialogOpen(); i++) { console.log('      dialog closed with OK:', await tv.focus()); await tv.ok(1500); }
};

try {
  console.log(`== ${CONFIG.host}`);
  await home();
  await tv.shot(out, '1_home');
  const rendered = check(true, 'home page renders', (await posters()) >= 6, `${await posters()} posters visible`);
  const layer = check(true, 'TV layer loaded', await p.evaluate(() => !!window.__tv));

  if (rendered && layer) {
    const seen = new Set();
    for (const dir of ['down', 'down', 'right', 'right', 'right', 'down', 'right']) { await tv.key(dir); seen.add(await tv.focus()); }
    check(true, 'D-pad moves focus', seen.size >= 4, `${seen.size} different targets in 7 presses`);

    for (let i = 0; i < 8 && !(await focusHasImage()); i++) await tv.key('down');
    const onPoster = await focusHasImage();
    check(true, 'D-pad reaches a poster', onPoster, await tv.focus());
    if (onPoster) {
      const before = where();
      await tv.ok(5000);
      const state = await tv.state();
      await tv.shot(out, '2_title');
      check(true, 'OK opens a tile', where() !== before || state.modal || state.player, `${before} -> ${where()}`);
      const handled = await tv.back(2500);
      if (handled === 'unhandled') await p.goBack().catch(() => {}); // the app does the same: web.goBack()
      await p.waitForTimeout(3000);
      await tv.shot(out, '3_back');
      check(true, 'BACK returns home', where() === before && (await posters()) >= 6, where());
    }

    await home();
    await p.evaluate(() => window.__tv.open({ type: 'movie', id: 550 }));
    check(false, 'phone remote: open a title', await waitFor(async () => /550/.test(where()) && (await p.evaluate(() => /fight club/i.test(document.body.innerText)))), where());
    await home();
    await p.evaluate(() => window.__tv.search('batman'));
    check(false, 'phone remote: search', await waitFor(async () => p.evaluate(() => /batman/i.test(document.body.innerText))), where());
  }
  check(true, 'no TV-layer errors', errors.length === 0, errors[0] || '');
} catch (e) {
  check(true, 'run completed', false, e.message.split('\n')[0]);
}
await tv.browser.close();
console.log(failed ? `== ${CONFIG.host}: FAILED (${failed})` : `== ${CONFIG.host}: passed`);
process.exit(failed ? 1 : 0);
