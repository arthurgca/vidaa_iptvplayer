import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { onXtreamCacheClear, xtreamResponse } from './client.js';
import { forEachJsonRow } from './jsonRows.js';
import { LiveIndex } from './liveIndex.js';
import { MovieIndex } from './movieIndex.js';
import { normalizeChannelRow } from './normalizer.js';
import type { Channel } from '../types.js';

type Kind = 'live' | 'movies' | 'series';
const ACTIONS = { live: 'get_live_streams', movies: 'get_vod_streams', series: 'get_series' } as const;
const TTL = { live: 3600_000, movies: 6 * 3600_000, series: 6 * 3600_000 };
const LABEL = { live: 'live', movies: 'movie', series: 'series' };
const HEADER_TIMEOUT_MS = 15_000, TOTAL_TIMEOUT_MS = 120_000;

interface Entry { expires: number; value: LiveIndex | MovieIndex }
const entries = new Map<Kind, Entry>();
const pending = new Map<Kind, Promise<LiveIndex | MovieIndex>>();
let generation = 0;
onXtreamCacheClear(() => { generation += 1; entries.clear(); pending.clear(); });

/**
 * The three big provider lists are streamed straight into their indexes: rows are parsed in small
 * batches between other requests, normalized once, and only the index is kept. The raw provider
 * JSON (tens of MB for 50,000 titles) is never held as one string or one array.
 */
async function build(kind: Kind): Promise<LiveIndex | MovieIndex> {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS);
  try {
    const response = await xtreamResponse(ACTIONS[kind], controller.signal);
    clearTimeout(timer); timer = setTimeout(() => controller.abort(), TOTAL_TIMEOUT_MS);
    const body = Readable.fromWeb(response.body as unknown as ReadableStream<Uint8Array>);
    let isArray: boolean;
    let index: LiveIndex | MovieIndex;
    if (kind === 'live') {
      const channels: Channel[] = []; let position = 0; const shared = new Map<string, string>();
      const share = (value: string) => { let one = shared.get(value); if (one === undefined) { one = value; shared.set(value, value); } return one; };
      isArray = await forEachJsonRow(body, row => {
        const channel = normalizeChannelRow(row, position++); if (!channel) return;
        channel.categoryId = share(channel.categoryId); if (channel.extension) channel.extension = share(channel.extension);
        channels.push(channel);
      });
      index = LiveIndex.of(channels);
    } else {
      const movies = new MovieIndex(null, kind);
      isArray = await forEachJsonRow(body, row => movies.add(row));
      index = movies.finish();
    }
    body.destroy();
    // Xtream may report expired authentication as HTTP 200 with an object instead of a list.
    if (!isArray) throw new Error(`The provider returned invalid ${LABEL[kind]} catalog data.`);
    return index;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('The IPTV provider timed out.');
    throw error;
  } finally { clearTimeout(timer); }
}

async function catalog(kind: Kind) {
  const hit = entries.get(kind);
  if (hit && hit.expires > Date.now()) return hit.value;
  const running = pending.get(kind);
  if (running) return running;
  const started = generation;
  const task = build(kind).then(value => {
    if (started === generation) entries.set(kind, { value, expires: Date.now() + TTL[kind] });
    return value;
  }).finally(() => { if (pending.get(kind) === task) pending.delete(kind); });
  pending.set(kind, task);
  return task;
}

export const liveCatalog = () => catalog('live') as Promise<LiveIndex>;
export const movieCatalog = () => catalog('movies') as Promise<MovieIndex>;
export const seriesCatalog = () => catalog('series') as Promise<MovieIndex>;
