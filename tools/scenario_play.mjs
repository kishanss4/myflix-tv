import { launch } from './tvsim.mjs';
const out = process.argv[2] || 'tests/shots';
const tv = await launch();
const p = tv.page;
const step = async (name) => { const s = await tv.state(); console.log(name.padEnd(20), '|', await tv.focus(), '| player=' + s.player, 'modal=' + s.modal, s.path + s.search); await tv.shot(out, name); };
await tv.goto('/home'); await p.waitForTimeout(6000);
// Hero Play → player
await tv.ok(12000); await step('p1_hero_play');
console.log('back ->', await tv.back(2500)); await step('p2_back_from_player');
// Phone: open TV show modal and pick a season via the custom picker
await p.evaluate(() => window.__tv.open({ type: 'tv', id: 1399 })); await p.waitForTimeout(6000); await step('p3_open_tv');
const sel = await p.evaluate(() => { const s = document.querySelector('#season-selector'); return s ? s.getBoundingClientRect().top : null; });
console.log('season selector top', sel);
for (let i = 0; i < 6; i++) { const f = await tv.focus(); if (f.startsWith('select')) break; await tv.key('down'); }
await step('p4_to_select');
await tv.ok(600); await step('p5_picker');
await tv.key('down', 2, 200); await tv.ok(3000); await step('p6_season_chosen');
console.log('season value', await p.evaluate(() => document.querySelector('#season-selector').value));
await tv.key('down'); await step('p7_episode');
// Phone: play S1E3 directly
await p.evaluate(() => window.__tv.open({ type: 'tv', id: 1399, play: true, season: 1, episode: 3 })); await p.waitForTimeout(12000); await step('p8_phone_play_ep');
console.log('iframe', await p.evaluate(() => [...document.querySelectorAll('iframe')].map(f => f.src).filter(s => !/youtube/.test(s)).join(' ')));
await tv.back(2500); await step('p9_back');
await tv.back(2500); await step('p10_back2');
// Phone: search
await p.evaluate(() => window.__tv.search('batman')); await p.waitForTimeout(5000); await step('p11_search');
await tv.key('down'); await tv.key('right'); await step('p12_search_nav');
console.log('popups blocked', tv.log.popups, 'native blocked calls', tv.log.native.filter(x => x[0] === 'blocked').length);
await tv.browser.close();
