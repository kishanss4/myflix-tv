// TV simulator: reproduces the Android app's page pipeline in desktop Chromium so the
// TV layer (tv.js / tv.css) can be tested with remote-key presses and screenshots.
//
//   node tools/tvsim.mjs <scenario> [outDir]
//
// Mirrors PageInterceptor.java: viewport meta rewrite + tv.css/tv.js injection,
// /__tvapp__/ asset serving, ad/popup blocking, service-worker 404.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.resolve(HERE, '../android/assets');

// Site values, from the same config the build uses (override with SITE_CONFIG=<file>).
const CFG = JSON.parse(execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  ['-c', 'import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding="utf-8"))))',
    process.env.SITE_CONFIG || path.resolve(HERE, '../configs/7movies.yaml')], { encoding: 'utf8' }));
const TV_SITE = { routes: CFG.routes, selectors: CFG.selectors, spa: CFG.spa, play: CFG.play };
export const SITE = new URL(CFG.home).origin;
export const HOME_PATH = new URL(CFG.home).pathname;
export const CONFIG = CFG;
// Chrome where installed; Windows always has Edge (same engine). Override with PW_CHANNEL.
export const CHANNEL = process.env.PW_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome');

export const AD_HOSTS = CFG.block_extra;
function blocked(host) {
  const parts = host.split('.');
  for (let i = 0; i < parts.length - 1; i++) if (AD_HOSTS.includes(parts.slice(i).join('.'))) return true;
  return false;
}

export function rewriteHtml(html, scale = 1) {
  const s = scale.toFixed(4);
  const head = `<meta name="viewport" content="width=1280, initial-scale=${s}, minimum-scale=${s}, maximum-scale=${s}, user-scalable=no">` +
    `<link rel="stylesheet" href="/__tvapp__/tv.css"><script src="/__tvapp__/tv.js"></script>`;
  html = html.replace(/<meta[^>]+name\s*=\s*["']viewport["'][^>]*>/gi, '');
  const m = /<head[^>]*>/i.exec(html);
  return m ? html.slice(0, m.index + m[0].length) + head + html.slice(m.index + m[0].length) : head + html;
}

export async function launch({ headless = true, trailers = false, unreachable = [] } = {}) {
  const browser = await chromium.launch({ channel: CHANNEL, headless });
  // same user agent as MainActivity.desktopUserAgent
  const userAgent = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, userAgent });
  const log = { native: [], blockedReq: 0, popups: 0 };
  await ctx.exposeBinding('__natLog', (_src, m, a) => { log.native.push([m, a]); });
  await ctx.addInitScript(() => {
    const mk = m => (tok, a) => { window.__natLog(m, a); return null; };
    window.TVNative = { state: mk('state'), ready: mk('ready'), showKeyboard: mk('showKeyboard'), blocked: mk('blocked'), toast: mk('toast'), player: mk('player'), playerReply: mk('playerReply'), imeTap: mk('imeTap') };
  });
  await ctx.route('**/*', async route => {
    const req = route.request();
    const u = new URL(req.url());
    if (blocked(u.hostname)) { log.blockedReq++; return route.abort(); }
    // same rule as AdBlocker.isAdLoader
    if (u.host !== CFG.host && /^\/[A-Za-z0-9]{8,24}\/\d{5,7}\/?$/.test(u.pathname) && (req.headers().referer || SITE).startsWith(SITE)) { log.blockedReq++; return route.abort(); }
    if (unreachable.some(h => u.hostname === h || u.hostname.endsWith('.' + h))) { log.unreachable = (log.unreachable || 0) + 1; return route.abort('connectionrefused'); }
    if (['xhr', 'fetch', 'media'].includes(req.resourceType()) && /vidrift|vidout/.test(req.frame()?.url() || '') && !/vidrift|vidout|tmdb|theintrodb|github|cloudflare|google/.test(u.hostname)) { log.media = log.media || {}; log.media[u.hostname] = (log.media[u.hostname] || 0) + 1; }
    if (u.pathname.startsWith('/__tvapp__/')) {
      const f = u.pathname.slice('/__tvapp__/'.length);
      let body = fs.readFileSync(f === 'tv.js' && process.env.TVJS ? process.env.TVJS : path.join(ASSETS, 'tv', f), 'utf8');
      const isSite = u.host === CFG.host;
      if (f === 'tv.js') body = `window.__TV_CFG=${JSON.stringify(isSite ? { token: 'sim', trailers, site: TV_SITE } : { frame: true, site: TV_SITE })};\n` + body;
      return route.fulfill({ status: 200, contentType: f.endsWith('.css') ? 'text/css' : 'application/javascript', body });
    }
    // Player iframes (same rule as PageInterceptor.isPlayerDocument): inject the TV layer in frame mode.
    // a pop-up's first navigation has no frame yet and req.frame() throws: abort it, as the app refuses pop-ups
    let frame = null;
    if (req.isNavigationRequest()) { try { frame = req.frame(); } catch (e) { return route.abort(); } }
    if (frame && frame !== frame.page()?.mainFrame() && !/youtube|google/.test(u.host)) {
      const resp = await route.fetch().catch(() => null);
      if (!resp) return route.abort();
      const ct = resp.headers()['content-type'] || '';
      if (resp.status() === 200 && ct.includes('text/html')) {
        const html = (await resp.text()).replace(/<head[^>]*>/i, m => m + '<link rel="stylesheet" href="/__tvapp__/tv.css"><script src="/__tvapp__/tv.js"></script>');
        log.framesInjected = (log.framesInjected || 0) + 1;
        return route.fulfill({ response: resp, body: html, headers: { ...resp.headers(), 'content-type': 'text/html; charset=utf-8' } });
      }
      return route.fulfill({ response: resp });
    }
    if (u.host === CFG.host) {
      if (CFG.routes.service_worker.includes(u.pathname)) return route.fulfill({ status: 404, body: '' });
      if (req.isNavigationRequest() && req.frame() === req.frame().page()?.mainFrame()) {
        const resp = await route.fetch();
        const ct = resp.headers()['content-type'] || '';
        if (resp.status() === 200 && ct.includes('text/html')) {
          return route.fulfill({ response: resp, body: rewriteHtml(await resp.text()), headers: { ...resp.headers(), 'content-type': 'text/html; charset=utf-8' } });
        }
        return route.fulfill({ response: resp });
      }
    }
    if (u.host === 'image.tmdb.org' && u.pathname.startsWith('/t/p/original/')) {
      const size = /\.png$/i.test(u.pathname) ? 'w500' : 'w1280';
      return route.continue({ url: req.url().replace('/t/p/original/', `/t/p/${size}/`) });
    }
    return route.continue();
  });
  let page = null;
  ctx.on('page', p => { if (page && p !== page) { log.popups++; p.close().catch(() => {}); } });
  page = await ctx.newPage();
  const tv = {
    page, log, browser,
    async goto(p = HOME_PATH) { if (p === '/home') p = HOME_PATH; // the older scripts name the original site's home
      await page.goto(SITE + p, { waitUntil: 'domcontentloaded', timeout: 60000 }); },
    async key(dir, n = 1, wait = 380) { for (let i = 0; i < n; i++) { await page.evaluate(d => window.__tv.key(d, false), dir); await page.waitForTimeout(wait); } },
    async ok(wait = 1200) { await page.evaluate(() => window.__tv.ok()); await page.waitForTimeout(wait); },
    async back(wait = 1000) { const r = await page.evaluate(() => window.__tv.back()); await page.waitForTimeout(wait); return r; },
    // Phone player API, same path as the app: __tv.playerCmd → player frame → TVNative.playerReply
    async playerCmd(o, timeout = 9000) {
      const id = 'sim' + Math.random().toString(36).slice(2);
      await page.evaluate(o => window.__tv.playerCmd(o), { ...o, id });
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const hit = log.native.find(x => x[0] === 'playerReply' && JSON.parse(x[1]).id === id);
        if (hit) return JSON.parse(hit[1]);
        await page.waitForTimeout(150);
      }
      return { ok: false, error: 'timeout' };
    },
    lastPlayerInfo() { const x = [...log.native].reverse().find(x => x[0] === 'player'); return x ? JSON.parse(x[1]) : null; },
    async pkey(k, wait = 700) { const r = await page.evaluate(k => window.__tv.playerKey(k), k); await page.waitForTimeout(wait); return r; },
    async state() { return JSON.parse(await page.evaluate(() => window.__tv.state())); },
    async focus() {
      return page.evaluate(() => {
        const c = window.__tv._debug.current();
        if (!c) return '(none)';
        const r = c.getBoundingClientRect();
        const label = (c.getAttribute('aria-label') || c.getAttribute('data-title') || c.textContent || c.id || c.className || '').toString().replace(/\s+/g, ' ').trim().slice(0, 50);
        return `${c.tagName.toLowerCase()}${c.id ? '#' + c.id : ''}.${String(c.className).split(' ')[0]} "${label}" @${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
      });
    },
    async shot(dir, name) { await page.screenshot({ path: path.join(dir, name + '.png') }); },
  };
  return tv;
}
