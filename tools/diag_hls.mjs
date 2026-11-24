import { launch } from './tvsim.mjs';
const tv = await launch(); const p = tv.page;
await tv.goto('/home'); await p.waitForTimeout(5000);
for (const [label, o] of [['vidout movie', { type: 'movie', id: 1318447 }], ['vidrift episode', { type: 'tv', id: 1399, season: 1, episode: 2 }]]) {
  await p.evaluate(o => window.__tv.open({ ...o, play: true }), o); await p.waitForTimeout(16000);
  const f = p.frames().find(fr => /vidout|vidrift/.test(fr.url()));
  const info = await f.evaluate(() => {
    const H = window.Hls;
    const cands = Object.keys(window).filter(k => { try { const v = window[k]; return v && typeof v === 'object' && v.config && typeof v.startLoad === 'function'; } catch (e) { return false; } });
    const inst = cands.length ? window[cands[0]] : null;
    const v = document.querySelector('video');
    const buf = v && v.buffered.length ? [v.buffered.start(0), v.buffered.end(v.buffered.length - 1)].map(x => +x.toFixed(1)) : null;
    return { hlsGlobal: !!H, version: H && H.version, defaults: H && { maxBufferLength: H.DefaultConfig.maxBufferLength, maxMaxBufferLength: H.DefaultConfig.maxMaxBufferLength, backBufferLength: H.DefaultConfig.backBufferLength, maxBufferSize: H.DefaultConfig.maxBufferSize },
      instanceOnWindow: cands, instCfg: inst && { maxBufferLength: inst.config.maxBufferLength, backBufferLength: inst.config.backBufferLength, maxBufferSize: inst.config.maxBufferSize, abrEwmaDefaultEstimate: inst.config.abrEwmaDefaultEstimate }, levels: inst && inst.levels && inst.levels.map(l => l.height + 'p@' + Math.round(l.bitrate / 1000) + 'k'), buffered: buf, t: v && +v.currentTime.toFixed(1) };
  }).catch(e => 'ERR ' + e.message);
  console.log(label, JSON.stringify(info));
  await tv.back(1500); if ((await tv.state()).player) await tv.back(2000); await tv.back(1500);
}
await tv.browser.close();
