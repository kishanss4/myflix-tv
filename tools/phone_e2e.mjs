// End-to-end: phone remote UI  ⇄  bridge (stands in for RemoteServer.java)  ⇄  simulated TV app on the real site.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { launch, CHANNEL } from './tvsim.mjs';
const DIR = 'android/assets/phone', OUT = 'tests/shots';
const tv = await launch(); const tp = tv.page;
await tv.goto('/home'); await tp.waitForTimeout(6000);
const log = [];
const srv = http.createServer(async (req, res) => {
  const body = await new Promise(r => { let b = ''; req.on('data', d => b += d); req.on('end', () => r(b)); });
  res.setHeader('Content-Type', 'application/json');
  if (req.url.startsWith('/api/state')) {
    const s = await tv.state();
    return res.end(JSON.stringify({ tv: s, player: s.player ? tv.lastPlayerInfo() : null, pointer: false, adblock: true, blocked: tv.log.blockedReq, popupsBlocked: 0, trailers: false, ready: true, device: 'Sim TV', app: 'netout-tv' }));
  }
  if (req.url === '/api/cmd') {
    const c = JSON.parse(body); log.push('cmd ' + JSON.stringify(c));
    if (c.cmd === 'open') await tp.evaluate(o => window.__tv.open(o), c);
    else if (c.cmd === 'search') await tp.evaluate(q => window.__tv.search(q), c.q);
    else if (c.cmd === 'key') await tp.evaluate(k => k === 'ok' ? window.__tv.ok() : window.__tv.key(k, false), c.key).catch(() => {});
    return res.end('{"ok":true}');
  }
  if (req.url === '/api/player') {
    const c = JSON.parse(body); log.push('player ' + c.action + (c.group ? ' ' + c.group + '=' + c.label : ''));
    const r = await tv.playerCmd(c);
    return res.end(JSON.stringify(r));
  }
  const f = path.join(DIR, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', f.endsWith('.js') ? 'application/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html');
  res.end(fs.readFileSync(f));
}).listen(18081);

const browser = await chromium.launch({ channel: CHANNEL });
const phone = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
phone.on('pageerror', e => console.log('PHONE PAGEERR', e.message));
await phone.goto('http://127.0.0.1:18081/'); await phone.waitForTimeout(2500);
await phone.fill('#q', 'game of thrones'); await phone.waitForTimeout(2500);
await phone.locator('.tile').first().click(); await phone.waitForTimeout(3500);
console.log('phone sheet:', await phone.textContent('#d-title'), '| episodes listed:', await phone.locator('.ep').count());
await phone.screenshot({ path: `${OUT}/e2e_phone_sheet.png` });
await phone.locator('.ep button').nth(1).click(); // ▶ on episode 2
await phone.waitForTimeout(1000);
console.log('phone switched to tab:', await phone.evaluate(() => document.querySelector('.tabbtn.active').dataset.tab));
// wait for playback + options on the phone
for (let i = 0; i < 40; i++) { await phone.waitForTimeout(1000); if (await phone.locator('#np-groups .opt').count()) break; }
const groupsTxt = await phone.evaluate(() => [...document.querySelectorAll('#np-groups .grp')].map(g => g.querySelector('.grp-t').textContent + ': ' + [...g.querySelectorAll('.opt')].map(o => o.textContent + (o.classList.contains('sel') ? '*' : '')).join(', ')).join('\n'));
console.log('PHONE PLAYING TAB:\n  title:', await phone.textContent('#np-title'), '| time', await phone.textContent('#np-cur'), '/', await phone.textContent('#np-dur'), '\n ', groupsTxt.replace(/\n/g, '\n  '));
await phone.screenshot({ path: `${OUT}/e2e_phone_playing.png`, fullPage: true });
// change audio from the phone
const english = phone.locator('#np-groups .grp', { hasText: 'Audio' }).locator('.opt', { hasText: /^English$/ });
if (await english.count()) { await english.first().click(); await phone.waitForTimeout(4000); }
const tvAudio = await tp.frames().find(f => /vidout|vidrift/.test(f.url()))?.evaluate(() => [...document.querySelectorAll('li.track-selector[data-type=audio] span, button.lb-opt')].map(e => e.textContent.trim() + ':' + getComputedStyle(e).fontWeight).join(' ')).catch(() => '?');
console.log('TV audio list after phone tap (bold=700 is selected):', tvAudio);
console.log('phone audio chips:', await phone.evaluate(() => { const g = [...document.querySelectorAll('#np-groups .grp')].find(x => /audio/i.test(x.textContent)); return g ? [...g.querySelectorAll('.opt')].map(o => o.textContent + (o.classList.contains('sel') ? '*' : '')).join(', ') : 'none'; }));
// pause from phone
await phone.click('#np-toggle'); await phone.waitForTimeout(2500);
console.log('after phone pause → TV paused:', tv.lastPlayerInfo().paused, '| phone button:', await phone.textContent('#np-toggle'));
await phone.click('#np-toggle'); await phone.waitForTimeout(2500);
console.log('after phone play  → TV paused:', tv.lastPlayerInfo().paused);
// seek via slider
await phone.evaluate(() => { const s = document.getElementById('np-seek'); s.value = 1200; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); });
await phone.waitForTimeout(3000);
console.log('after phone seek to 20:00 → TV t =', tv.lastPlayerInfo().t);
await phone.screenshot({ path: `${OUT}/e2e_phone_after.png` });
await tv.shot(OUT, 'e2e_tv_after');
console.log('bridge log:', log.join(' | '));
await browser.close(); await tv.browser.close(); srv.close();
