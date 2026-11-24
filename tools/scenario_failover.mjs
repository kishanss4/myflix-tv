// Server failover: make the default server's stream host unreachable and check the player recovers by itself.
import { launch } from './tvsim.mjs';
const id = +(process.argv[2] || 1300968);
async function run(unreachable) {
  const tv = await launch({ unreachable });
  const p = tv.page;
  await tv.goto('/home'); await p.waitForTimeout(5000);
  await p.evaluate(id => window.__tv.open({ type: 'movie', id, play: true }), id);
  const samples = [];
  for (let i = 0; i < 8; i++) {
    await p.waitForTimeout(5000);
    const f = p.frames().find(f => /vidrift|vidout|rpm/.test(f.url()));
    const info = f ? await f.evaluate(() => { const v = document.querySelector('video'); const lab = [...document.querySelectorAll('button.lb-btn')].find(b => /quality/i.test(b.innerText)); const st = document.querySelector('.preroll-status, .loader-status, .fatal'); return { t: v ? +v.currentTime.toFixed(1) : null, paused: v ? v.paused : null, label: lab ? lab.innerText.replace(/\s+/g, ' ') : null, status: st && st.offsetParent ? st.innerText.replace(/\s+/g, ' ').slice(0, 60) : null }; }).catch(e => ({ err: e.message.slice(0, 40) })) : { frame: 'none' };
    samples.push(`${(i + 1) * 5}s ${JSON.stringify(info)}`);
  }
  await tv.shot('tests/shots', 'failover_' + (unreachable.length ? 'blocked' : 'normal'));
  console.log(samples.join('\n'));
  console.log('media hosts', JSON.stringify(tv.log.media), '| refused', tv.log.unreachable || 0);
  const hosts = Object.keys(tv.log.media || {});
  await tv.browser.close();
  return hosts;
}
console.log('=== RUN 1: normal ===');
const hosts = await run([]);
console.log('=== RUN 2: default stream host(s) unreachable:', hosts.join(','), '===');
await run(hosts.filter(h => !/vidrift|netout/.test(h)));
