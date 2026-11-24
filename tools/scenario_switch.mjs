// Verifies that player menu choices really apply, using remote keys only:
//  - vidout player: Audio & Subtitles → change audio language
//  - vidrift player: Quality/Server → switch to another server, video keeps playing
import { launch } from './tvsim.mjs';
const out = 'tests/shots';
const tv = await launch();
const p = tv.page;
const pf = re => p.frames().find(f => re.test(f.url()));
let FR = /vidrift|vidout/;
const frameEval = (fn, arg) => { const f = pf(FR); return f ? f.evaluate(fn, arg).catch(e => 'ERR ' + e.message.slice(0, 60)) : 'no-frame'; };
const vid = () => frameEval(() => { const v = document.querySelector('video'); return v ? { paused: v.paused, t: +v.currentTime.toFixed(1), rs: v.readyState, src: (v.currentSrc || '').slice(0, 40) } : null; });
const focus = () => frameEval(() => { const c = document.querySelector('.tvf'); if (!c || !window.__tvFrame._nav()) return null; const r = c.getBoundingClientRect(); return { text: (c.getAttribute('aria-label') || c.innerText || c.textContent || '').replace(/\s+/g, ' ').trim(), x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
const target = re => frameEval(src => { const re = new RegExp(src, 'i'); const it = window.__tvFrame._gather().filter(it => re.test((it.el.getAttribute('aria-label') || it.el.innerText || it.el.textContent || '').replace(/\s+/g, ' ').trim())).sort((a, b) => a.r.left - b.r.left)[0]; if (!it) return null; return { x: it.r.left + it.r.width / 2, y: it.r.top + it.r.height / 2, text: it.el.innerText }; }, re.source);
async function goTo(re, label) {
  re = new RegExp(re.source, 'i');
  for (let i = 0; i < 25; i++) {
    let f = await focus();
    if (!f) { await tv.pkey('down', 600); f = await focus(); }
    const t = await target(re);
    if (!t) { console.log('  target not visible:', re, 'focus=', f && f.text); return false; }
    if (f && re.test(f.text) && Math.abs(f.x - t.x) < 6 && Math.abs(f.y - t.y) < 6) return true;
    if (!f) { await tv.pkey('down', 400); continue; }
    const dx = t.x - f.x, dy = t.y - f.y;
    await tv.pkey(Math.abs(dy) > 12 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left'), 380);
  }
  console.log('  could not reach', re, 'focus=', (await focus())?.text); return false;
}
await tv.goto('/home'); await p.waitForTimeout(5000);

// ---------- vidout: audio language ----------
FR = /vidout/;
await p.evaluate(() => window.__tv.open({ type: 'movie', id: 1318447, play: true })); await p.waitForTimeout(15000);
console.log('vidout video', JSON.stringify(await vid()));
await tv.pkey('down', 800);
console.log('reach Audio&Subs:', await goTo(/^audio & subtitles$/));
await tv.pkey('ok', 1500);
const audioBefore = await frameEval(() => [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && /^(hindi|english)$/i.test(e.textContent.trim())).map(e => e.textContent.trim() + ':' + getComputedStyle(e).fontWeight + ':' + getComputedStyle(e).color).join(' '));
console.log('audio before', audioBefore);
console.log('reach English:', await goTo(/^english$/));
await tv.pkey('ok', 3000);
await tv.shot(out, 'sw1_vidout_audio_english');
const reopen = async () => { await tv.pkey('down', 600); await goTo(/^audio & subtitles$/); await tv.pkey('ok', 1200); };
await reopen();
const audioAfter = await frameEval(() => [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && /^(hindi|english)$/i.test(e.textContent.trim())).map(e => e.textContent.trim() + ':' + getComputedStyle(e).fontWeight + ':' + getComputedStyle(e).color).join(' '));
console.log('audio after ', audioAfter);
await tv.shot(out, 'sw2_vidout_audio_menu_after');
console.log('video after audio switch', JSON.stringify(await vid()));
await tv.back(800); await tv.back(2500);
console.log('exited player:', !(await tv.state()).player);

// ---------- vidrift: server switch ----------
FR = /vidrift/;
await p.evaluate(() => window.__tv.open({ type: 'movie', id: 1300968, play: true })); await p.waitForTimeout(16000);
console.log('vidrift video', JSON.stringify(await vid()));
const serverLabel = () => frameEval(() => { const b = [...document.querySelectorAll('button.lb-btn')].find(b => /quality/i.test(b.innerText)); return b ? b.innerText.replace(/\s+/g, ' ') : null; });
console.log('server label before:', await serverLabel());
await tv.pkey('down', 800);
console.log('reach Quality/Server:', await goTo(/^quality/));
await tv.pkey('ok', 1500);
await tv.shot(out, 'sw3_vidrift_quality_menu');
const opts = await frameEval(() => [...document.querySelectorAll('button')].filter(b => b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && b.getBoundingClientRect().width > 4).map(b => b.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 40).join(' | '));
console.log('visible buttons:', opts);

const servers = await frameEval(() => [...document.querySelectorAll('button.panel-item')].filter(b => b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).map(b => b.innerText.trim() + (b.classList.contains('active') ? '*' : '')).join(','));
console.log('servers visible:', servers);
const cur0 = ((await serverLabel()) || '').split('·').pop().trim();
const pickName = ['Titan', 'Lyra', 'Atlas'].find(n => n !== cur0);
console.log('switching to', pickName, await goTo(new RegExp('^' + pickName + '$')));
await tv.pkey('ok', 12000);
await tv.shot(out, 'sw5_vidrift_after_switch');
console.log('server label after:', await serverLabel(), '| video', JSON.stringify(await vid()));
await tv.back(800); await tv.back(800); await tv.back(2500);
console.log('exited player:', !(await tv.state()).player, '| popups', tv.log.popups, '| blocked', tv.log.blockedReq);
await tv.browser.close();
