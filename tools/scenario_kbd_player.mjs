// TV keyboard typing with the remote + phone player API (options / select / seek / toggle).
import { launch } from './tvsim.mjs';
const out = 'tests/shots';
const tv = await launch(); const p = tv.page;
p.on('pageerror', e => { if (!/querySelector'|innerHTML'/.test(e.message)) console.log('PAGEERR', e.message.slice(0, 120)); });
await tv.goto('/home'); await p.waitForTimeout(6000);
// --- reach the search icon with the remote ---
await tv.key('up', 3, 350);
for (let i = 0; i < 14; i++) { if (/tmdb-toggle-btn/.test(await tv.focus())) break; await tv.key('right', 1, 300); }
console.log('focus:', await tv.focus());
await tv.ok(1200);
let s = await tv.state();
console.log('keyboard open after OK on search icon:', s.keyboard);
await tv.shot(out, 'k1_keyboard');
// --- type with D-pad only ---
const keyPos = k => p.evaluate(k => { const e = [...document.querySelectorAll('.tv-kbd-key')].find(x => x.dataset.k === k); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, k);
const curPos = () => p.evaluate(() => { const e = document.querySelector('.tv-kbd-key.on'); const r = e.getBoundingClientRect(); return { k: e.dataset.k, x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
let presses = 0;
async function typeKey(k) {
  for (let i = 0; i < 20; i++) {
    const c = await curPos(); if (c.k === k) break;
    const t = await keyPos(k); const dx = t.x - c.x, dy = t.y - c.y;
    await tv.key(Math.abs(dy) > 10 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left'), 1, 60); presses++;
  }
  await tv.ok(120); presses++;
}
for (const ch of 'batman') await typeKey(ch);
await p.waitForTimeout(1500);
console.log('typed via', presses, 'presses; input value =', await p.evaluate(() => document.getElementById('tmdb-search').value), '| path', (await tv.state()).path);
await tv.shot(out, 'k2_typed_live_results');
await typeKey('done'); await p.waitForTimeout(2500);
s = await tv.state();
console.log('after Search key: keyboard', s.keyboard, '| path', s.path + s.search, '| focus', await tv.focus());
await tv.shot(out, 'k3_results_focus');
// --- phone typing while keyboard open ---
await tv.ok(3000); await tv.back(1500);

// --- player API (vidout movie) ---
await p.evaluate(() => window.__tv.open({ type: 'movie', id: 1318447, play: true })); await p.waitForTimeout(15000);
console.log('player info:', JSON.stringify(tv.lastPlayerInfo()));
let r = await tv.playerCmd({ action: 'options' });
console.log('options ok', r.ok, r.error || '', (r.groups || []).map(g => g.title + ': ' + g.items.map(i => i.label + (i.sel ? '*' : '')).join(',')).join(' | '));
const audio = (r.groups || []).find(g => g.key === 'audio');
if (audio) {
  const idx = audio.items.findIndex(i => !i.sel);
  r = await tv.playerCmd({ action: 'select', group: 'audio', index: idx, label: audio.items[idx].label });
  const a2 = (r.groups || []).find(g => g.key === 'audio');
  console.log('select audio', audio.items[idx].label, '→ ok', r.ok, '| now:', a2 && a2.items.map(i => i.label + (i.sel ? '*' : '')).join(','));
}
const q = (r.groups || []).find(g => g.key === 'quality');
if (q) { const qi = q.items.findIndex(i => /720/.test(i.label)); r = await tv.playerCmd({ action: 'select', group: 'quality', index: qi, label: q.items[qi].label }); console.log('select quality 720p → ok', r.ok, (r.groups || []).find(g => g.key === 'quality').items.map(i => i.label + (i.sel ? '*' : '')).join(',')); }
r = await tv.playerCmd({ action: 'toggle' }); console.log('toggle → paused', r.info && r.info.paused);
r = await tv.playerCmd({ action: 'toggle' }); console.log('toggle → paused', r.info && r.info.paused);
r = await tv.playerCmd({ action: 'seekTo', to: 600 }); await p.waitForTimeout(1500); console.log('seekTo 600 → t', tv.lastPlayerInfo().t);
await tv.shot(out, 'k4_player_after_phone');
await tv.back(1500); await tv.back(2500);
r = await tv.playerCmd({ action: 'info' }); console.log('after exit → ', JSON.stringify(r));
await tv.browser.close();
