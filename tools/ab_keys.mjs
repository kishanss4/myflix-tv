import { launch } from './tvsim.mjs';
const tv = await launch(); const p = tv.page;
await tv.goto('/home'); await p.waitForTimeout(9000);
const c = await p.context().newCDPSession(p); await c.send('Emulation.setCPUThrottlingRate', { rate: 4 });
const seq = ['down', 'right', 'right', 'right', 'down', 'left', 'left', 'down', 'right', 'up'];
const times = [], frames = [];
await p.evaluate(() => { window.__fr = []; let l = performance.now(); (function f(t) { window.__fr.push(t - l); l = t; requestAnimationFrame(f); })(performance.now()); });
for (let i = 0; i < 30; i++) {
  times.push(await p.evaluate(d => { const t = performance.now(); window.__tv.key(d, false); return performance.now() - t; }, seq[i % seq.length]));
  await p.waitForTimeout(450);
}
const fr = await p.evaluate(() => window.__fr.slice(5));
times.sort((a, b) => a - b);
const slow = fr.filter(x => x > 50).length;
console.log(`${(process.env.TVJS ? 'OLD' : 'NEW').padEnd(4)} key median ${times[15].toFixed(1)}ms  p90 ${times[27].toFixed(1)}ms | frames ${fr.length} in ${(fr.reduce((a, b) => a + b, 0) / 1000).toFixed(1)}s, ${slow} slow (>50ms)`);
await tv.browser.close();
