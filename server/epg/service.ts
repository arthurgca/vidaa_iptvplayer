import { createReadStream } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable, pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { dataDir, getConfig } from '../config.js';
import type { Channel, Program } from '../types.js';
import { xtream } from '../xtream/client.js';
import { EpgChannelIndex } from './matcher.js';
import { StringPool, XmltvScanner } from './xmltv.js';
import { ChannelSchedule } from './channelSchedule.js';
import { scheduleWindow } from './schedule.js';
import { normalizeEpgRows } from './xtream.js';
import { slicer } from '../util/slicer.js';

/** XMLTV retention: what the guide and the live panels can show, nothing older or later. */
export const EPG_WINDOW_BEFORE = 3 * 3600_000;
export const EPG_WINDOW_AFTER = 36 * 3600_000;
const MAX_XMLTV_BYTES = 100 * 1024 * 1024;
/** Longest stretch of synchronous EPG work before handing the event loop back to requests. */

interface EpgCache {
  refreshedAt: number;
  channelNames: Map<string, string[]>;
  programs: Map<string, ChannelSchedule>;
  programCount: number;
  index: EpgChannelIndex;
}
const cachePath = path.join(dataDir, 'epg-cache.ndjson');
const legacyCachePath = path.join(dataDir, 'epg-cache.json');
const emptyCache = (): EpgCache => ({ refreshedAt: 0, channelNames: new Map(), programs: new Map(), programCount: 0, index: new EpgChannelIndex(new Map()) });
let cache = emptyCache();
let refreshing: Promise<void> | null = null;
let generation = 0;


function buildCache(refreshedAt: number, channelNames: Map<string, string[]>, programs: Map<string, ChannelSchedule>, programCount: number): EpgCache {
  return { refreshedAt, channelNames, programs, programCount, index: new EpgChannelIndex(channelNames, programs.keys()) };
}

/** Compact NDJSON grouped by channel: a header, then one line per channel, written and read in slices. */
async function persistCache(value: EpgCache, expectedGeneration = generation) {
  const temporary = `${cachePath}.${expectedGeneration}.tmp`;
  const handle = await open(temporary, 'w');
  try {
    const slice = slicer();
    let batch = `${JSON.stringify({ version: 2, refreshedAt: value.refreshedAt })}\n`;
    const ids = new Set([...value.channelNames.keys(), ...value.programs.keys()]);
    for (const id of ids) {
      batch += `${JSON.stringify([id, value.channelNames.get(id) || [], value.programs.get(id)?.rows() || []])}\n`;
      if (batch.length > 256 * 1024) { await handle.write(batch); batch = ''; }
      await slice();
    }
    if (batch) await handle.write(batch);
  } finally { await handle.close(); }
  if (expectedGeneration !== generation) { await unlink(temporary).catch(() => undefined); return false; }
  await rename(temporary, cachePath);
  return true;
}

async function loadCache(): Promise<EpgCache> {
  const lines = createInterface({ input: createReadStream(cachePath, 'utf8'), crlfDelay: Infinity });
  const channelNames = new Map<string, string[]>(); const programs = new Map<string, ChannelSchedule>();
  const slice = slicer(); const text = new StringPool();
  let refreshedAt = 0; let programCount = 0; let header = true;
  const windowStart = Date.now() - EPG_WINDOW_BEFORE;
  for await (const line of lines) {
    if (!line) continue;
    if (header) { header = false; const value = JSON.parse(line) as { version?: number; refreshedAt?: number }; if (value.version !== 2) throw new Error('Unknown EPG cache.'); refreshedAt = Number(value.refreshedAt) || 0; continue; }
    const [id, names, rows] = JSON.parse(line) as [string, string[], Array<[number, number, string, string?]>];
    if (names.length) channelNames.set(id, names);
    const list = new ChannelSchedule(id);
    for (const [start, end, title, description] of rows) if (end >= windowStart) list.push(start, end, text.get(title), description ? text.get(description) : undefined);
    if (list.length) { list.sort(); programs.set(id, list); programCount += list.length; }
    await slice();
  }
  return buildCache(refreshedAt, channelNames, programs, programCount);
}

export async function initEpg() {
  try { cache = await loadCache(); } catch { cache = emptyCache(); }
  await unlink(legacyCachePath).catch(() => undefined);
  const config = getConfig();
  if (config.xmltvUrl && Date.now() - cache.refreshedAt > config.epgRefreshHours * 3600_000) void refreshEpg().catch(() => undefined);
  setInterval(() => void refreshEpg().catch(() => undefined), 30 * 60_000).unref();
}

/** Stream, gunzip when the payload starts with the gzip magic bytes, and scan XMLTV without one big string. */
async function downloadXmltv(url: URL, signal: AbortSignal, windowStart: number, windowEnd: number) {
  const response = await fetch(url, { signal, headers: { 'user-agent': 'VIDAA-IPTV/1.0', accept: 'application/xml,text/xml,application/gzip,*/*' } });
  if (!response.ok || !response.body) throw new Error(`XMLTV server returned HTTP ${response.status}.`);
  if (Number(response.headers.get('content-length') || 0) > MAX_XMLTV_BYTES) throw new Error('XMLTV file exceeds the 100 MB safety limit.');
  const source = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>);
  const iterator = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const first = await iterator.next();
  const head = first.done ? undefined : Buffer.from(first.value);
  async function* raw() {
    if (head) yield head;
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) yield next.value;
  }
  let stream: AsyncIterable<Buffer> = Readable.from(raw());
  if (head && head[0] === 0x1f && head[1] === 0x8b) {
    const gunzip = createGunzip();
    pipeline(stream as Readable, gunzip, () => undefined);
    stream = gunzip;
  }
  const scanner = new XmltvScanner(windowStart, windowEnd);
  const decoder = new TextDecoder('utf-8');
  const slice = slicer();
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      bytes += chunk.byteLength;
      if (bytes > MAX_XMLTV_BYTES) throw new Error('XMLTV file exceeds the 100 MB safety limit.');
      scanner.push(decoder.decode(chunk, { stream: true }));
      await slice();
    }
    scanner.push(decoder.decode());
  } finally { (stream as Readable).destroy(); source.destroy(); }
  for (const list of scanner.programs.values()) { list.sort(); await slice(); }
  return scanner;
}

export async function refreshEpg(force = false): Promise<void> {
  if (refreshing) return refreshing;
  const config = getConfig();
  if (!config.xmltvUrl) return;
  if (!force && Date.now() - cache.refreshedAt < config.epgRefreshHours * 3600_000) return;
  const startedInGeneration = generation;
  refreshing = (async () => {
    const url = new URL(config.xmltvUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('XMLTV URL must use HTTP or HTTPS.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5 * 60_000);
    try {
      const now = Date.now();
      const scanner = await downloadXmltv(url, controller.signal, now - EPG_WINDOW_BEFORE, now + EPG_WINDOW_AFTER);
      if (startedInGeneration !== generation) return;
      const next = buildCache(Date.now(), scanner.channelNames, scanner.programs, scanner.programCount);
      if (!await persistCache(next, startedInGeneration) || startedInGeneration !== generation) return;
      cache = next;
    } finally { clearTimeout(timeout); }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

/** Clear memory and disk, and prevent an older in-flight refresh from restoring stale data. */
export async function clearEpg() {
  generation += 1;
  cache = emptyCache();
  await persistCache(cache);
}

function programWindow(programs: Program[]) {
  const now = Date.now();
  const current = programs.find((program) => program.start <= now && program.end > now);
  const next = programs.find((program) => program.start >= (current?.end || now));
  const progress = current ? Math.max(0, Math.min(100, Math.round(((now - current.start) / (current.end - current.start)) * 100))) : 0;
  return { current, next, progress };
}

/** O(1) XMLTV lookup per channel (pre-indexed ID and normalized name), then the provider's own EPG. */
export async function scheduleForChannel(channel: Channel, start = Date.now() - 6 * 3600_000, end = Date.now() + 48 * 3600_000, full = true, reportFailure = false): Promise<Program[]> {
  const matched = cache.index.match(channel);
  if (matched) {
    const programs = scheduleWindow(cache.programs.get(matched)?.between(start, end) || [], start, end);
    if (programs.length) return programs;
  }
  try {
    let result: Record<string, unknown> | undefined;
    if (full) result = await xtream('get_simple_data_table', { stream_id: channel.id }).catch(() => undefined) as Record<string, unknown> | undefined;
    const hasListings = result && (Array.isArray(result) ? result.length > 0 : Array.isArray(result.epg_listings) && result.epg_listings.length > 0);
    if (!hasListings) result = await xtream('get_short_epg', { stream_id: channel.id, limit: full ? '100' : '4' }) as Record<string, unknown>;
    if (!result || !Array.isArray(result) && !Array.isArray(result.epg_listings)) throw new Error('Invalid EPG response.');
    const rows = (Array.isArray(result) ? result : result.epg_listings || []) as Record<string, unknown>[];
    const programs = normalizeEpgRows(rows, channel.epgChannelId || channel.id);
    return scheduleWindow(programs, start, end);
  } catch { if (reportFailure) throw new Error('EPG retrieval failed.'); return []; }
}

export async function epgForChannel(channel: Channel) {
  try {
    const programs = await scheduleForChannel(channel, undefined, undefined, false, true);
    const window = programWindow(programs);
    return { ...window, status: window.current ? 'current' : window.next ? 'empty' : 'unavailable' };
  } catch { return { progress: 0, status: 'error' }; }
}

export function epgStatus() { return { refreshedAt: cache.refreshedAt, programCount: cache.programCount, channelCount: cache.channelNames.size }; }
