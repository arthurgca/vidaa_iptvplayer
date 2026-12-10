// Real HTTP checks of the production server: playback proxy (Gate 3) and asset/API delivery (Gate 1).
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const USER = 'secret-user', PASSWORD = 'secret-pass';
let child: ChildProcess, provider: Server, directory: string, base: string, providerUrl: string;
const served: string[] = [];
let streamClosedAt = 0, streamStartedAt = 0;
const listen = async (server: Server) => { await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); return (server.address() as { port: number }).port; };
const close = (server: Server) => new Promise<void>(resolve => server.close(() => resolve()));
const video = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));

function manifest() {
  return ['#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:6',
    '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x1',
    '#EXT-X-MAP:URI="/cdn/init.mp4"',
    '#EXTINF:6,', 'seg1.ts',
    '#EXTINF:6,', `${providerUrl}/abs/seg2.ts`,
    '#EXTINF:6,', '../other/seg3.ts?part=3', ''].join('\n');
}

function serveProvider(req: IncomingMessage, res: import('node:http').ServerResponse) {
  const url = new URL(req.url!, 'http://fixture');
  served.push(url.pathname + url.search);
  if (url.pathname === '/player_api.php') {
    res.setHeader('content-type', 'application/json');
    const action = url.searchParams.get('action');
    res.end(JSON.stringify(action === 'get_live_streams' ? Array.from({ length: 400 }, (_, i) => ({ stream_id: i + 1, name: `Channel ${i + 1}`, category_id: 'news' }))
      : action ? [] : { user_info: { auth: 1, status: 'Active' } }));
    return;
  }
  // The provider answers the stream URL with a redirect to a CDN path: relative URIs resolve against that final URL.
  if (url.pathname === `/live/${USER}/${PASSWORD}/101.m3u8`) { res.writeHead(302, { location: '/cdn/path/live/master.m3u8?sig=abc' }); res.end(); return; }
  if (url.pathname === '/cdn/path/live/master.m3u8') { res.setHeader('content-type', 'application/vnd.apple.mpegurl'); res.end(manifest()); return; }
  if (url.pathname === '/cdn/path/live/key.bin') { res.end('KEY'); return; }
  if (url.pathname === '/cdn/init.mp4') { res.end('INIT'); return; }
  if (url.pathname === '/cdn/path/live/seg1.ts') { res.setHeader('content-type', 'video/mp2t'); res.end('SEG1'); return; }
  if (url.pathname === '/abs/seg2.ts') { res.setHeader('content-type', 'video/mp2t'); res.end('SEG2'); return; }
  if (url.pathname === '/cdn/path/other/seg3.ts' && url.searchParams.get('part') === '3') { res.setHeader('content-type', 'video/mp2t'); res.end('SEG3'); return; }
  if (url.pathname === `/movie/${USER}/${PASSWORD}/7.mp4`) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const headers = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'last-modified': 'Mon, 01 Jan 2024 00:00:00 GMT' };
    if (!range) { res.writeHead(200, { ...headers, 'content-length': video.length }); res.end(video); return; }
    const start = Number(range[1]), end = range[2] ? Number(range[2]) : video.length - 1;
    res.writeHead(206, { ...headers, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${video.length}` });
    res.end(video.subarray(start, end + 1)); return;
  }
  if (url.pathname === `/live/${USER}/${PASSWORD}/202.ts`) {
    // An endless live stream: only the client leaving can end it.
    streamStartedAt = Date.now(); streamClosedAt = 0;
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    const timer = setInterval(() => res.write(Buffer.alloc(188 * 7, 0x47)), 10);
    res.on('close', () => { clearInterval(timer); streamClosedAt = Date.now(); });
    return;
  }
  res.writeHead(404); res.end();
}

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'vidaa-delivery-'));
  const dist = path.join(directory, 'dist');
  await mkdir(path.join(dist, 'assets'), { recursive: true });
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>fixture</title><script type="module" src="/assets/index-fixture.js"></script>');
  await writeFile(path.join(dist, 'assets', 'index-fixture.js'), `export const words = ${JSON.stringify(Array.from({ length: 400 }, (_, i) => `word${i}`))};\n`);
  provider = createServer(serveProvider);
  providerUrl = `http://127.0.0.1:${await listen(provider)}`;
  const reservation = createServer(); const port = await listen(reservation); await close(reservation);
  base = `http://127.0.0.1:${port}`;
  const env = { ...process.env };
  for (const key of ['XTREAM_BASE_URL', 'XTREAM_USERNAME', 'XTREAM_PASSWORD', 'XMLTV_URL', 'PREFERRED_LIVE_FORMAT', 'LANGUAGE']) delete env[key];
  Object.assign(env, { DATA_DIR: path.join(directory, 'data'), STATIC_DIR: dist, PORT: String(port), NODE_ENV: 'test' });
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env, windowsHide: true, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const saved = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ xtreamBaseUrl: providerUrl, xtreamUsername: USER, xtreamPassword: PASSWORD }) });
  expect(saved.status).toBe(200);
}, 20000);
afterAll(async () => {
  child?.kill(); if (provider) await close(provider);
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('/api/play proxy', () => {
  it('rewrites a redirected HLS manifest into opaque same-origin URIs that never expose the account', async () => {
    const response = await fetch(`${base}/api/play/live/101?ext=m3u8`, { headers: { 'accept-encoding': 'gzip' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('mpegurl');
    expect(response.headers.get('content-encoding')).toBeNull(); // playback is never compressed
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text = await response.text();
    // The CSP is a fixed header that names loopback for the TV's own bridges; every other header and the body are scanned.
    const everything = text + JSON.stringify([...response.headers].filter(([name]) => name !== 'content-security-policy'));
    for (const secret of [USER, PASSWORD, providerUrl, '127.0.0.1', 'sig=abc']) expect(everything).not.toContain(secret);
    const uris = [...text.matchAll(/URI="([^"]+)"/g)].map(match => match[1]!).concat(text.split('\n').filter(line => line && !line.startsWith('#')));
    expect(uris).toHaveLength(5);
    for (const uri of uris) expect(uri).toMatch(/^\/api\/play\/hls\/[A-Za-z0-9_-]+\.(bin|mp4|ts)$/);
    // Each opaque URI resolves to the resource the provider manifest meant, relative to the post-redirect URL.
    const bodies = await Promise.all(uris.map(async uri => (await fetch(base + uri)).text()));
    expect(bodies).toEqual(['KEY', 'INIT', 'SEG1', 'SEG2', 'SEG3']);
    expect(served).toContain('/cdn/path/other/seg3.ts?part=3');
    expect((await fetch(`${base}/api/play/hls/unknown-token.ts`)).status).toBe(404);
  });

  it('forwards byte ranges as 206 with the provider media headers', async () => {
    const response = await fetch(`${base}/api/play/movie/7?ext=mp4`, { headers: { range: 'bytes=10-19' } });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(`bytes 10-19/${video.length}`);
    expect(response.headers.get('content-length')).toBe('10');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(video.subarray(10, 20));
    const full = await fetch(`${base}/api/play/movie/7?ext=mp4`);
    expect(full.status).toBe(200); expect(full.headers.get('content-length')).toBe(String(video.length));
    expect((await full.arrayBuffer()).byteLength).toBe(video.length);
  });

  it('aborts the provider fetch as soon as the client socket closes', async () => {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/play/live/202?ext=ts`, { signal: controller.signal });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    await reader.read(); await reader.read();
    expect(streamStartedAt).toBeGreaterThan(0); expect(streamClosedAt).toBe(0);
    const leftAt = Date.now(); controller.abort();
    for (let i = 0; i < 50 && !streamClosedAt; i++) await new Promise(resolve => setTimeout(resolve, 20));
    expect(streamClosedAt).toBeGreaterThan(0);
    expect(streamClosedAt - leftAt).toBeLessThan(500);
  });
});

describe('delivery headers', () => {
  it('serves hashed assets compressed and immutable, and the shell uncached with a CSP', async () => {
    const asset = await fetch(`${base}/assets/index-fixture.js`, { headers: { 'accept-encoding': 'gzip' } });
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-encoding')).toBe('gzip');
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toContain('word399');
    expect((await fetch(`${base}/assets/missing-file.js`)).status).toBe(404);
    const shell = await fetch(`${base}/`);
    expect(shell.headers.get('cache-control')).toBe('no-store');
    expect(shell.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(shell.headers.get('content-security-policy')).toContain("media-src 'self' blob:");
    // VIDAA 9's HiUtils bridge (launcher install) is a synchronous XHR to the TV's own services on localhost:9009.
    expect(shell.headers.get('content-security-policy')).toContain("connect-src 'self' http://localhost:* http://127.0.0.1:*");
    const route = await fetch(`${base}/live`);
    expect(route.status).toBe(200); expect(route.headers.get('cache-control')).toBe('no-store');
  });

  it('compresses API responses and leaves uncompressed clients alone', async () => {
    const compressed = await fetch(`${base}/api/xtream/live/catalog`, { headers: { 'accept-encoding': 'gzip' } });
    expect(compressed.headers.get('content-encoding')).toBe('gzip');
    expect(compressed.headers.get('vary')).toMatch(/accept-encoding/i);
    expect(compressed.headers.get('cache-control')).toBe('no-store');
    expect(await compressed.json()).toHaveLength(400);
    const plain = await fetch(`${base}/api/xtream/live/catalog`, { headers: { 'accept-encoding': 'identity' } });
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(await plain.json()).toHaveLength(400);
    for (const removed of ['xtream/live-categories', 'xtream/live-streams', 'xtream/vod', 'xtream/series', 'xtream/streams/live']) {
      expect((await fetch(`${base}/api/${removed}`)).status).toBe(404);
    }
  });
});
