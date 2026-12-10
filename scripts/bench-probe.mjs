import v8 from 'node:v8';
// Loaded into the server under benchmark (node --import): event-loop blocking and memory, reported over IPC.
// Not used in production.
let last = performance.now(), maxBlock = 0, stepBlock = 0, peakRss = 0, idleNoise = 0;
const PERIOD = 2;
setInterval(() => {
  const now = performance.now();
  const block = now - last - PERIOD; maxBlock = Math.max(maxBlock, block); stepBlock = Math.max(stepBlock, block); last = now;
}, PERIOD);
setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage.rss()); }, 20);
process.on('message', async message => {
  if (message === 'reset') { maxBlock = 0; stepBlock = 0; peakRss = process.memoryUsage.rss(); last = performance.now(); process.send({ ok: true }); return; }
  if (message === 'noise') {
    // Timer jitter of an idle loop on this OS: reported next to the result, never subtracted from it.
    maxBlock = 0; await new Promise(resolve => setTimeout(resolve, 1000)); idleNoise = maxBlock; process.send({ idleNoise }); return;
  }
  if (message === 'peek') {
    // Per-step figures for diagnosis: block and RSS since the previous peek, without forcing a collection.
    process.send({ ...process.memoryUsage(), maxBlock: stepBlock, peakRss }); stepBlock = 0; return;
  }
  if (message === 'spaces') {
    process.send(Object.fromEntries(v8.getHeapSpaceStatistics().map(space => [space.space_name, { size: +(space.space_size / 1048576).toFixed(1), used: +(space.space_used_size / 1048576).toFixed(1) }])));
    return;
  }
  if (message === 'stats') {
    const block = maxBlock;
    globalThis.gc?.(); await new Promise(resolve => setTimeout(resolve, 50)); globalThis.gc?.();
    const memory = process.memoryUsage();
    process.send({ maxBlock: block, peakRss, rss: memory.rss, heapUsed: memory.heapUsed, external: memory.external, arrayBuffers: memory.arrayBuffers });
  }
});
