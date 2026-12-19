// Phone remote UI test against a mock TV server (same files the app serves).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { CHANNEL } from './tvsim.mjs';
const DIR = 'android/assets/phone';
const cmds = [];
const srv = http.createServer((req, res) => {
  if (req.url.startsWith('/api/state')) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ tv: { path: '/home', title: 'NetOut', player: false, modal: false }, pointer: false, adblock: true, blocked: 42, popupsBlocked: 3, trailers: false, ready: true })); }
  if (req.url === '/api/cmd') { let b = ''; req.on('data', d => b += d); req.on('end', () => { cmds.push(JSON.parse(b)); res.end('{"ok":true}'); }); return; }
  const f = path.join(DIR, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', f.endsWith('.js') ? 'application/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html');
  res.end(fs.readFileSync(f));
}).listen(18080);
const browser = await chromium.launch({ channel: CHANNEL });
const ctx = await browser.newContext({ ...devices['Pixel 7'] });
const page = await ctx.newPage();
page.on('pageerror', e => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:18080/');
await page.waitForTimeout(3500);
await page.screenshot({ path: 'tests/shots/phone_1_trending.png' });
await page.fill('#q', 'game of thrones'); await page.waitForTimeout(2500);
await page.screenshot({ path: 'tests/shots/phone_2_search.png' });
console.log('tiles', await page.locator('.tile').count());
await page.locator('.tile').first().click(); await page.waitForTimeout(3000);
await page.screenshot({ path: 'tests/shots/phone_3_sheet.png' });
console.log('title', await page.textContent('#d-title'), '| eps', await page.locator('.ep').count());
await page.locator('.ep button').nth(2).click(); await page.waitForTimeout(800);
console.log('after ▶ episode: sheet hidden =', await page.evaluate(() => document.getElementById('sheet').hidden), '| tab =', await page.evaluate(() => document.querySelector('.tabbtn.active').dataset.tab));
await page.click('.tabbtn[data-tab=remote]'); await page.waitForTimeout(800);
await page.screenshot({ path: 'tests/shots/phone_4_remote.png', fullPage: true });
for (const k of ['up', 'ok', 'back', 'playpause']) await page.locator(`[data-key=${k}]`).first().dispatchEvent('pointerdown');
await page.fill('#typetext', 'inception'); await page.click('.typebox button'); await page.waitForTimeout(500);
console.log('COMMANDS SENT:', JSON.stringify(cmds));
await browser.close(); srv.close();
