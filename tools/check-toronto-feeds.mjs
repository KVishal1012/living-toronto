// One-shot diagnostic. No API credentials, scheduled runs or provider calls.
const base = process.argv[2] ?? 'https://living-toronto.onrender.com';
async function read(path) {
  const response = await fetch(new URL(path,base),{ signal:AbortSignal.timeout(100000) });
  if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
  return response;
}
const sources = await (await read('/api/sources')).json();
const snapshot = await (await read('/api/snapshot')).json();
for (const [id,route] of [['aircraft'],['celestrak'],['metrolinx-go','GO-BR'],['metrolinx-up','UP-UP']]) {
  const h = sources.find(s=>s.id===id)?.health;
  if (!h) { console.error(id,'missing'); process.exitCode=1; continue; }
  const entities = snapshot.up.filter(e=>e.source===id);
  console.log(id,h.state,'poll seconds',h.intervalMs/1000,h.error ?? '');
  if (h.state !== 'ok') { process.exitCode=1; continue; }
  if (route) {
    if (entities.length) throw new Error('Unexpected regional train records in public snapshot');
    const response = await read('/regional-rail.png?route='+route);
    const image = Buffer.from(await response.arrayBuffer());
    if (image.subarray(1,4).toString() !== 'PNG') throw new Error('Invalid route image');
    console.log(route,'image bytes',image.length);
  } else if (id==='celestrak') {
    const sky = snapshot.env.find(v=>v.key==='satellites')?.value;
    if (!sky?.tracked) throw new Error('No orbital catalogue loaded');
    console.log('tracked',sky.tracked,'above horizon',sky.aboveHorizon,sky.coverage);
  } else {
    const fresh = entities.filter(e=>e.expires>snapshot.now && e.t>=snapshot.now-240000);
    console.log(fresh.length,'current aircraft reports');
    if (!fresh.length) process.exitCode=1;
  }
}
