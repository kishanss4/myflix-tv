// Player remote test: play/pause, seek, open controls, server switching, audio/subtitle menus, back.
import { launch } from './tvsim.mjs';
const out = process.argv[2] || 'tests/shots';
const which = process.argv[3] || 'movie';
const movieId = +(process.argv[4] || 1318447);
const menuRe = new RegExp(process.argv[5] || 'audio|subtit', 'i');
const tv = await launch();
const p = tv.page;
const pf = () => p.frames().find(f => /vidrift|vidout/.test(f.url()));
const vid = async () => { const f = pf(); if (!f) return 'no-frame'; return f.evaluate(() => { const v = document.querySelector('video'); return v ? `paused=${v.paused} t=${v.currentTime.toFixed(1)}` : 'no-video'; }).catch(e => 'err ' + e.message.slice(0, 40)); };
const ffocus = async () => { const f = pf(); if (!f) return '-'; return f.evaluate(() => { const c = document.querySelector('.tvf'); if (!c) return '(no focus)'; const r = c.getBoundingClientRect(); return ((c.getAttribute('aria-label') || c.title || c.innerText || c.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40) || '<' + c.tagName.toLowerCase() + '.' + String(c.className).split(' ')[0] + '>') + ` @${Math.round(r.left)},${Math.round(r.top)}`; }).catch(() => '?'); };
const step = async (name) => { const s = await tv.state(); console.log(name.padEnd(18), '| video', await vid(), '| focus', await ffocus(), '| helper', s.playerHelper, '| player', s.player); await tv.shot(out, name); };
await tv.goto('/home'); await p.waitForTimeout(5000);
if (which === 'movie') await p.evaluate(id => window.__tv.open({ type: 'movie', id, play: true }), movieId);
else await p.evaluate(() => window.__tv.open({ type: 'tv', id: 1399, play: true, season: 1, episode: 2 }));
await p.waitForTimeout(16000);
await step(which + '_1_playing');
await tv.pkey('ok', 900); await step(which + '_2_paused');
await tv.pkey('ok', 900); await step(which + '_3_resumed');
await tv.pkey('right', 300); await tv.pkey('right', 900); await step(which + '_4_seek20');
await tv.pkey('down', 900); await step(which + '_5_controls');
const seen = [];
for (let i = 0; i < 14; i++) { const f = await ffocus(); seen.push(f); if (menuRe.test(f)) break; await tv.pkey('right', 350); }
console.log('controls walked:', seen.join(' | '));
if (!menuRe.test(await ffocus())) { for (let i = 0; i < 4; i++) { await tv.pkey('up', 350); const f = await ffocus(); seen.push(f); if (menuRe.test(f)) break; for (let j = 0; j < 6 && !menuRe.test(await ffocus()); j++) await tv.pkey('right', 350); if (menuRe.test(await ffocus())) break; } }
await step(which + '_6_on_menu_btn');
await tv.pkey('ok', 1500); await step(which + '_7_menu_open');
await tv.pkey('down', 500); await tv.pkey('down', 500); await step(which + '_8_menu_nav');
console.log('back ->', await tv.back(900)); await step(which + '_9_back_closes_menu');
console.log('back ->', await tv.back(2500)); await step(which + '_10_back_exits');
console.log('framesInjected', tv.log.framesInjected, 'popups', tv.log.popups, 'blockedReq', tv.log.blockedReq);
await tv.browser.close();
