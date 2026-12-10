import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Request, Response } from 'express';

/** Time allowed until the provider answers with headers. Once media flows there is no total limit. */
export const HEADER_TIMEOUT_MS = 15_000;
const MANIFEST_LIMIT = 4 * 1024 * 1024;
const TOKEN_LIMIT = 4096;
const HLS_ROUTE = '/api/play/hls/';

/**
 * Ephemeral token table: playlists reference provider URLs only through random tokens, so the TV never
 * sees credentials and the route can fetch nothing but URLs the provider itself published (no open proxy).
 * Insertion order doubles as LRU order; repeated live playlist refreshes reuse a segment's token.
 */
const targets = new Map<string, string>();
const tokens = new Map<string, string>();
export function clearPlaybackTokens() { targets.clear(); tokens.clear(); }
export function playbackToken(url: string) {
  let token = tokens.get(url);
  if (token) targets.delete(token);
  else { token = randomBytes(18).toString('base64url'); tokens.set(url, token); }
  targets.set(token, url);
  while (targets.size > TOKEN_LIMIT) {
    const [oldest, target] = targets.entries().next().value as [string, string];
    targets.delete(oldest); tokens.delete(target);
  }
  return token;
}
export function playbackTarget(token: string) {
  const key = token.replace(/\.[^.]*$/, '');
  const url = targets.get(key);
  if (url) { targets.delete(key); targets.set(key, url); }
  return url;
}

const proxiedUri = (uri: string, base: string) => {
  let url: URL;
  try { url = new URL(uri, base); } catch { return uri; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return uri; // data:, skd: and other key schemes stay as published
  const extension = /\.([a-z0-9]{1,5})$/i.exec(url.pathname)?.[1];
  return `${HLS_ROUTE}${playbackToken(url.toString())}${extension ? `.${extension.toLowerCase()}` : ''}`;
};

/** Resolve every URI against the final (post-redirect) playlist URL and route it through a token. */
export function rewriteManifest(text: string, base: string) {
  return text.replace(/^﻿/, '').split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return trimmed;
    if (trimmed.startsWith('#')) return trimmed.replace(/URI="([^"]*)"/g, (_, uri: string) => `URI="${proxiedUri(uri, base)}"`);
    return proxiedUri(trimmed, base);
  }).join('\n');
}

const isManifestType = (type: string) => /mpegurl/i.test(type);
const isMediaType = (type: string) => /^(video|audio)\//i.test(type) && !isManifestType(type);
const FORWARDED = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified'];

async function readText(reader: ReadableStreamDefaultReader<Uint8Array>, first: Uint8Array | undefined) {
  const parts: Buffer[] = []; let size = 0;
  for (let chunk = first; ; ) {
    if (chunk) {
      size += chunk.byteLength;
      if (size > MANIFEST_LIMIT) throw new Error('Playlist exceeds the safety limit.');
      parts.push(Buffer.from(chunk));
    }
    const next = await reader.read();
    if (next.done) break;
    chunk = next.value;
  }
  return Buffer.concat(parts).toString('utf8');
}

async function* mediaChunks(reader: ReadableStreamDefaultReader<Uint8Array>, first: Uint8Array | undefined) {
  try {
    if (first?.byteLength) yield first;
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      yield next.value;
    }
  } finally { void reader.cancel().catch(() => undefined); }
}

/**
 * Pass-through for one provider URL. The upstream request is bound to the TV's socket: when the
 * TV zaps or leaves (socket closed), the provider fetch is aborted at once, so a one-connection
 * Xtream account is free before the next channel opens.
 */
export async function proxyMedia(req: Request, res: Response, target: string, options: { manifest?: boolean } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => { if (!res.writableFinished) controller.abort(); };
  res.on('close', abort);
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, HEADER_TIMEOUT_MS);
  const headers: Record<string, string> = { accept: '*/*', 'accept-encoding': 'identity', 'user-agent': req.get('user-agent') || 'VIDAA-IPTV/1.0' };
  const range = req.get('range'); if (range) headers.range = range;
  let upstream: globalThis.Response;
  try {
    upstream = await fetch(target, { headers, signal: controller.signal, redirect: 'follow' });
  } catch {
    clearTimeout(timer);
    if (!res.headersSent && !res.destroyed) res.status(timedOut ? 504 : 502).end();
    return;
  }
  clearTimeout(timer);
  const reader = upstream.body?.getReader();
  if (controller.signal.aborted) { void reader?.cancel().catch(() => undefined); return; }
  const type = upstream.headers.get('content-type') || '';
  const finalUrl = upstream.url || target;
  if (!upstream.ok || !reader) {
    void reader?.cancel().catch(() => undefined);
    res.status(upstream.ok ? 502 : upstream.status).setHeader('cache-control', 'no-store');
    if (upstream.status === 416 && upstream.headers.get('content-range')) res.setHeader('content-range', upstream.headers.get('content-range')!);
    res.end(); return;
  }
  try {
    // Sniff the first bytes unless the provider clearly labelled media: some panels send
    // playlists as text/plain or octet-stream behind extension-less load-balancer URLs.
    let first: Uint8Array | undefined;
    let manifest = options.manifest || isManifestType(type) || /\.m3u8?$/i.test(new URL(finalUrl).pathname);
    if (!manifest && !isMediaType(type) && upstream.status === 200) {
      const next = await reader.read();
      first = next.done ? undefined : next.value;
      manifest = Boolean(first && Buffer.from(first.subarray(0, 32)).toString('utf8').replace(/^﻿/, '').trimStart().startsWith('#EXTM3U'));
    }
    if (manifest) {
      const text = await readText(reader, first);
      if (!text.replace(/^﻿/, '').trimStart().startsWith('#EXTM3U')) { if (!res.headersSent) res.status(502).end(); return; }
      res.status(200).set({ 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' }).send(rewriteManifest(text, finalUrl));
      return;
    }
    res.status(upstream.status);
    for (const name of FORWARDED) {
      const value = upstream.headers.get(name);
      if (value && !(name === 'content-length' && upstream.headers.get('content-encoding'))) res.setHeader(name, value);
    }
    res.setHeader('cache-control', 'no-store'); res.setHeader('x-accel-buffering', 'no');
    if (req.method === 'HEAD') { controller.abort(); void reader.cancel().catch(() => undefined); res.end(); return; }
    const body = Readable.from(mediaChunks(reader, first), { objectMode: false });
    body.on('error', () => { controller.abort(); res.destroy(); });
    res.on('close', () => body.destroy());
    body.pipe(res);
  } catch {
    controller.abort(); void reader.cancel().catch(() => undefined);
    if (!res.headersSent && !res.destroyed) res.status(502).end(); else res.destroy();
  }
}
