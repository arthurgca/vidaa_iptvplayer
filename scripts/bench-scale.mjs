// Gate 2 benchmark: the production server (build-server/) against a large synthetic provider.
//   15 000 live channels, 50 000 VODs, 5 000 series, gzip XMLTV with 4 000 channels / 192 000 programmes.
// Limits: peak RSS < 180 MB, longest event-loop block < 40 ms, /api/guide (6 channels) < 1 ms server time.
// Usage: npm run build && npm run bench:scale
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'build-server', 'index.js');
await access(entry).catch(() => { console.error('Run `npm run build` first (build-server/index.js is missing).'); process.exit(1); });
const LIMITS = { rssMb: 180, blockMs: 40, guideMs: 1 };
const SIZES = { channels: 15_000, vod: 50_000, series: 5_000, epgChannels: 4_000, programmesPerChannel: 48 };

// ---- synthetic provider ---------------------------------------------------------------------------
const now = Date.now(), hour = 3600_000, stamp = time => new Date(time).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
const categories = kind => Array.from({ length: 120 }, (_, i) => ({ category_id: `${kind}${i}`, category_name: `${kind} category ${i}` }));
const json = {
  get_live_categories: JSON.stringify(categories('live')), get_vod_categories: JSON.stringify(categories('vod')), get_series_categories: JSON.stringify(categories('series')),
  get_live_streams: JSON.stringify(Array.from({ length: SIZES.channels }, (_, i) => ({ num: i + 1, stream_id: 10_000 + i, name: `Channel ${i} HD`, category_id: `live${i % 120}`, stream_icon: `http://img.invalid/${i}.png`, epg_channel_id: i < SIZES.epgChannels ? `ch${i}.tv` : '', container_extension: 'ts' }))),
  get_vod_streams: JSON.stringify(Array.from({ length: SIZES.vod }, (_, i) => ({ stream_id: 200_000 + i, name: `Movie ${i} (${1980 + i % 45})`, category_id: `vod${i % 120}`, stream_icon: `http://img.invalid/m${i}.jpg`, rating: String(i % 10), added: String(1_600_000_000 + i), container_extension: 'mkv' }))),
  get_series: JSON.stringify(Array.from({ length: SIZES.series }, (_, i) => ({ series_id: 300_000 + i, name: `Series ${i}`, category_id: `series${i % 120}`, cover: `http://img.invalid/s${i}.jpg`, rating: '7', last_modified: String(1_600_000_000 + i) })))
};
const xmltv = (() => {
  const parts = ['<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="bench">\n'];
  for (let c = 0; c < SIZES.epgChannels; c++) parts.push(`<channel id="ch${c}.tv"><display-name>Channel ${c} HD</display-name></channel>\n`);
  for (let c = 0; c < SIZES.epgChannels; c++) {
    for (let p = 0; p < SIZES.programmesPerChannel; p++) {
      const start = now - 6 * hour + p * hour;
      parts.push(`<programme start="${stamp(start)}" stop="${stamp(start + hour)}" channel="ch${c}.tv"><title lang="en">Programme ${p} &amp; more</title><desc lang="en">Episode ${p} of the show on channel ${c}.</desc></programme>\n`);
    }
  }
  parts.push('</tv>\n');
  return gzipSync(Buffer.from(parts.join('')), { level: 6 });
})();
const provider = createServer((req, res) => {
  const url = new URL(req.url, 'http://provider');
  if (url.pathname === '/epg.xml.gz') { res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': xmltv.length }); res.end(xmltv); return; }
  if (url.pathname === '/player_api.php') {
    const action = url.searchParams.get('action');
    res.setHeader('content-type', 'application/json');
    res.end(action ? json[action] ?? '[]' : JSON.stringify({ user_info: { auth: 1, status: 'Active' } }));
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const providerUrl = `http://127.0.0.1:${provider.address().port}`;
const reservation = createServer(); await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
const base = `http://127.0.0.1:${port}`;

// ---- server under test -----------------------------------------------------------------------------
const data = await mkdtemp(path.join(tmpdir(), 'vidaa-bench-'));
const env = { ...process.env, NODE_ENV: 'production', PORT: String(port), DATA_DIR: data, XTREAM_BASE_URL: providerUrl, XTREAM_USERNAME: 'bench', XTREAM_PASSWORD: 'bench', XMLTV_URL: `${providerUrl}/epg.xml.gz`, EPG_REFRESH_HOURS: '6' };
// Same node flags as `npm start` (and the Docker CMD), so the figures are those of production.
const startFlags = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).scripts.start.split(/\s+/).filter(arg => arg.startsWith('--'));
const server = spawn(process.execPath, [...startFlags, '--expose-gc', '--import', pathToFileURL(path.join(root, 'scripts', 'bench-probe.mjs')).href, entry], { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
const ask = message => new Promise(resolve => { server.once('message', resolve); server.send(message); });
const timed = async (label, run) => { const started = performance.now(); const value = await run(); const ms = performance.now() - started; const probe = await ask('peek'); return { label, ms, value, probe }; };
const get = async (endpoint, init) => { const response = await fetch(base + endpoint, init); if (!response.ok) throw new Error(`${endpoint}: HTTP ${response.status}`); return response; };

let failed = false;
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ } await new Promise(resolve => setTimeout(resolve, 100)); }
  const { idleNoise } = await ask('noise');
  await ask('reset');
  const startup = await ask('peek');
  const steps = [];
  // A full refresh: re-download the 3 catalogs on demand and stream, gunzip and index the XMLTV file.
  steps.push(await timed('POST /api/refresh (XMLTV .xml.gz)', async () => (await get('/api/refresh', { method: 'POST' })).json()));
  steps.push(await timed('GET live catalog (15k)', async () => (await (await get('/api/xtream/live/catalog', { headers: { 'accept-encoding': 'gzip' } })).json()).length));
  steps.push(await timed('GET vod catalog window (50k index)', async () => (await (await get('/api/xtream/vod/catalog?offset=0&sort=added-desc')).json()).total));
  steps.push(await timed('GET series catalog window (5k index)', async () => (await (await get('/api/xtream/series/catalog?offset=0&sort=title-asc')).json()).total));
  steps.push(await timed('GET vod catalog sorted by title (50k)', async () => (await (await get('/api/xtream/vod/catalog?offset=600&sort=title-asc')).json()).total));
  steps.push(await timed('GET vod search "movie 4"', async () => (await (await get('/api/xtream/vod/catalog?search=movie%204')).json()).total));
  steps.push(await timed('GET vod details by id', async () => (await (await get('/api/xtream/vod/249999')).json()).id));
  const guide = [];
  for (let page = 0; page < 60; page++) {
    const response = await get(`/api/guide?offset=${(page * 6) % 3990}&start=${now}`);
    const body = await response.json();
    if (body.items.length !== 6 || !body.items.every(item => item.programs.length)) throw new Error('Guide page without XMLTV programmes.');
    guide.push(Number(/dur=([\d.]+)/.exec(response.headers.get('server-timing') || '')?.[1]));
  }
  for (let i = 0; i < 20; i++) await get(`/api/epg/${10_000 + i * 150}`);
  const spaces = await ask('spaces');
  const stats = await ask('stats');
  if (process.env.BENCH_VERBOSE) console.log('heap spaces (MB):', JSON.stringify(spaces));
  const epg = steps[0].value.epg;
  guide.sort((a, b) => a - b);
  const median = guide[guide.length >> 1], worst = guide[guide.length - 1];
  const mb = bytes => (bytes / 1048576).toFixed(1);
  console.log(`Node ${process.version} ${startFlags.join(' ')}`);
  console.log(`Startup: RSS ${mb(startup.rss)} MB (heap ${mb(startup.heapUsed)} MB).`);
  console.log(`XMLTV: ${(xmltv.length / 1048576).toFixed(1)} MB gzip; indexed ${epg.programCount} programmes on ${epg.channelCount} channels (window -3h/+36h).`);
  for (const step of steps) console.log(`  ${step.label.padEnd(40)} ${step.ms.toFixed(0).padStart(6)} ms   block ${step.probe.maxBlock.toFixed(1).padStart(5)} ms   rss ${mb(step.probe.rss)} MB (heap ${mb(step.probe.heapUsed)}/${mb(step.probe.heapTotal)}, external ${mb(step.probe.external)}, buffers ${mb(step.probe.arrayBuffers)})`);
  console.log(`  guide page server time: median ${median.toFixed(3)} ms, worst ${worst.toFixed(3)} ms (60 pages of 6 channels)`);
  console.log(`Memory: peak RSS ${mb(stats.peakRss)} MB, settled RSS ${mb(stats.rss)} MB, heap ${mb(stats.heapUsed)} MB.`);
  console.log(`Event loop: longest block ${stats.maxBlock.toFixed(1)} ms (idle timer jitter on this machine: ${idleNoise.toFixed(1)} ms).`);
  const checks = [
    ['peak RSS < 180 MB', stats.peakRss / 1048576 < LIMITS.rssMb],
    ['longest event-loop block < 40 ms', stats.maxBlock < LIMITS.blockMs],
    ['/api/guide (6 channels) < 1 ms', worst < LIMITS.guideMs]
  ];
  for (const [label, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); failed ||= !ok; }
} catch (error) {
  console.error(error); failed = true;
} finally {
  server.kill(); provider.close();
  await new Promise(resolve => setTimeout(resolve, 200));
  await rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.exit(failed ? 1 : 0);
