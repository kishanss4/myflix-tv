// Draws each app's launcher icon, Android TV banner and picker tile from configs/icons/<name>/brand.json.
//
//   node tools/make_icons.mjs [name ...]        (default: every folder in configs/icons)
//
// brand.json: { "logo": file in the same folder, "background": CSS, "title": banner text,
//   "launcherOnly", optional "color", "scale" (logo share of the icon, default 0.72), "pixelated", "full" (logo already is a
//   finished icon), "wordmark" (banner image used in place of logo + title), "grid": [names] (tile of other logos) }
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ICONS = path.join(ROOT, 'configs/icons');
const LAUNCHER = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
const names = process.argv.length > 2 ? process.argv.slice(2) : fs.readdirSync(ICONS).filter(n => fs.existsSync(path.join(ICONS, n, 'brand.json')));
const brandOf = n => JSON.parse(fs.readFileSync(path.join(ICONS, n, 'brand.json'), 'utf8'));
const data = (n, f) => `data:image/${f.endsWith('.svg') ? 'svg+xml' : 'png'};base64,${fs.readFileSync(path.join(ICONS, n, f)).toString('base64')}`;
const img = (n, f, b, css) => `<img src="${data(n, f)}" style="object-fit:contain;display:block;${b.pixelated ? 'image-rendering:pixelated;' : ''}${css}">`;

/** Square artwork of side s (px); radius is a share of the side. */
function square(n, s, radius) {
  const b = brandOf(n);
  if (b.grid) {
    const gap = s * 0.05, cell = (s - gap * 3) / 2;
    return `<div style="width:${s}px;height:${s}px;border-radius:${s * radius}px;background:${b.background};display:grid;grid-template-columns:repeat(2,${cell}px);gap:${gap}px;padding:${gap}px;box-sizing:border-box">${b.grid.map(g => square(g, cell, 0.2)).join('')}</div>`;
  }
  const size = s * (b.full ? 1.16 : b.scale || 0.72);
  return `<div style="width:${s}px;height:${s}px;border-radius:${s * radius}px;overflow:hidden;background:${b.background};display:flex;align-items:center;justify-content:center">${img(n, b.logo, b, `flex:none;width:${size}px;height:${size}px`)}</div>`; // a finished icon is enlarged to crop its own corners
}

function banner(n, w) {
  const b = brandOf(n), h = w * 9 / 16;
  let inner;
  if (b.wordmark) inner = img(n, b.wordmark, b, `width:${w * 0.76}px`);
  else if (b.grid) inner = `<div style="display:flex;gap:${w * 0.03}px">${b.grid.map(g => square(g, w * 0.2, 0.2)).join('')}</div>`;
  else inner = `<div style="display:flex;align-items:center;gap:${w * 0.05}px">${img(n, b.logo, b, `width:${w * 0.27}px;height:${w * 0.27}px`)}<span style="font:700 ${w * 0.125}px 'Segoe UI',Roboto,sans-serif;letter-spacing:-0.02em;color:${b.color || '#fff'}">${b.title}</span></div>`;
  return `<div style="width:${w}px;height:${h}px;background:${b.background};display:flex;align-items:center;justify-content:center">${inner}</div>`;
}

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome') });
const page = await browser.newPage();
async function draw(html, w, h, file) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<style>html,body{margin:0;background:transparent}</style>${html}`);
  await page.evaluate(() => Promise.all([...document.images].map(i => i.decode())));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
}
for (const n of names) {
  const dir = path.join(ICONS, n);
  for (const [density, s] of Object.entries(LAUNCHER)) await draw(square(n, s, 0.2), s, s, path.join(dir, `mipmap-${density}/ic_launcher.png`));
  if (brandOf(n).launcherOnly) { console.log('drew', n); continue; } // the phone app has no banner or tile
  await draw(banner(n, 320), 320, 180, path.join(dir, 'drawable-xhdpi/banner.png'));
  await draw(banner(n, 640), 640, 360, path.join(dir, 'drawable-xxxhdpi/banner.png'));
  await draw(square(n, 420, 0.07), 420, 420, path.join(dir, 'tile.png'));
  console.log('drew', n);
}
await browser.close();
