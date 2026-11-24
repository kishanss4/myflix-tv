import { launch } from './tvsim.mjs';
const tv = await launch(); const p = tv.page;
await tv.goto('/home'); await p.waitForTimeout(9000);
await tv.key('down', 2, 500);
const c = await p.context().newCDPSession(p);
await c.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 200 });
await c.send('Profiler.start');
const t = await p.evaluate(async () => { let tot = 0; for (let i = 0; i < 10; i++) { const s = performance.now(); window.__tv.key(i % 2 ? 'left' : 'right', false); tot += performance.now() - s; await new Promise(r => setTimeout(r, 400)); } return tot / 10; });
const { profile } = await c.send('Profiler.stop');
console.log('avg key ms (4x):', t.toFixed(1));
// self time by function (only tv.js and native/GC)
const dt = {}; const nodes = new Map(profile.nodes.map(n => [n.id, n]));
const sampleTime = {}; for (let i = 0; i < profile.samples.length; i++) sampleTime[profile.samples[i]] = (sampleTime[profile.samples[i]] || 0) + (profile.timeDeltas[i] || 0);
// build parent map to attribute native time to the nearest tv.js caller
const parent = new Map(); profile.nodes.forEach(n => (n.children || []).forEach(ch => parent.set(ch, n.id)));
for (const [id, us] of Object.entries(sampleTime)) {
  let n = nodes.get(+id), self = n.callFrame.functionName || '(anon)', owner = null;
  for (let x = n; x; x = nodes.get(parent.get(x.id))) { if (/tv\.js/.test(x.callFrame.url)) { owner = x.callFrame.functionName || '(anon)'; break; } }
  if (!owner) continue;
  const k = owner + (/tv\.js/.test(n.callFrame.url) ? '' : ' → ' + self);
  dt[k] = (dt[k] || 0) + us / 1000;
}
Object.entries(dt).sort((a, b) => b[1] - a[1]).slice(0, 18).forEach(([k, v]) => console.log(v.toFixed(1).padStart(7) + 'ms  ' + k));
await tv.browser.close();
