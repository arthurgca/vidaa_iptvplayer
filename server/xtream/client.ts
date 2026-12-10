import { getConfig } from '../config.js';

const allowedActions = new Set([
  'get_live_categories','get_live_streams','get_vod_categories','get_vod_streams','get_vod_info',
  'get_series_categories','get_series','get_series_info','get_short_epg','get_simple_data_table'
]);

interface CacheEntry { expires: number; value: unknown }
const cache = new Map<string, CacheEntry>();
const pending = new Map<string, Promise<unknown>>();
let cacheGeneration = 0;
const TTL: Record<string, number> = {
  get_live_categories: 12 * 3600_000, get_live_streams: 3600_000,
  get_vod_categories: 12 * 3600_000, get_vod_streams: 6 * 3600_000,
  get_series_categories: 12 * 3600_000, get_series: 6 * 3600_000,
  get_vod_info: 6 * 3600_000, get_series_info: 6 * 3600_000,
  get_short_epg: 5 * 60_000, get_simple_data_table: 5 * 60_000
};

export function normalizeBaseUrl(raw: string): URL {
  const value = raw.trim().replace(/\/+$/, '');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS provider URLs are allowed.');
  if (url.username || url.password) throw new Error('Do not include credentials in the server URL.');
  return url;
}

/** Live format: an explicit ts/m3u8 request (the player's decision, including its auto fallback) wins, then the configured format. */
export function liveExtension(requested: string | undefined, channelExtension: string | undefined) {
  if (requested === 'ts' || requested === 'm3u8') return requested;
  const preferred = getConfig().preferredLiveFormat;
  if (preferred === 'hls') return 'm3u8';
  if (preferred === 'ts') return 'ts';
  return channelExtension === 'm3u8' ? 'm3u8' : 'ts';
}

export function streamUrl(kind: 'live' | 'movie' | 'series', id: string, extension?: string): string {
  const config = getConfig();
  const base = normalizeBaseUrl(config.xtreamBaseUrl);
  const safe = extension && /^[a-z0-9]{1,5}$/i.test(extension) ? extension.toLowerCase() : undefined;
  const format = kind === 'live' ? liveExtension(safe, undefined) : safe || 'mp4';
  base.pathname = `${base.pathname.replace(/\/$/, '')}/${kind}/${encodeURIComponent(config.xtreamUsername)}/${encodeURIComponent(config.xtreamPassword)}/${encodeURIComponent(id)}.${format}`;
  return base.toString();
}

export async function xtream(action?: string, params: Record<string, string> = {}, candidate?: { baseUrl: string; username: string; password: string }): Promise<unknown> {
  if (action && !allowedActions.has(action)) throw new Error('Unsupported provider action.');
  const config = getConfig();
  const credentials = candidate || { baseUrl: config.xtreamBaseUrl, username: config.xtreamUsername, password: config.xtreamPassword };
  const url = normalizeBaseUrl(credentials.baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/player_api.php`;
  url.searchParams.set('username', credentials.username);
  url.searchParams.set('password', credentials.password);
  if (action) url.searchParams.set('action', action);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const key = `${url.origin}${url.pathname}?action=${action || ''}&${Object.entries(params).sort().map(([k,v]) => `${k}=${v}`).join('&')}`;
  const hit = cache.get(key);
  if (!candidate && hit && hit.expires > Date.now()) return hit.value;
  if (!candidate && pending.has(key)) return pending.get(key)!;
  const startedInGeneration = cacheGeneration;
  const task = (async () => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json', 'user-agent': 'VIDAA-IPTV/1.0' } });
    if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}.`);
    const body = await response.json();
    // Xtream may report expired authentication as HTTP 200 with an object instead of a list.
    if (['get_vod_streams', 'get_vod_categories', 'get_live_streams', 'get_live_categories', 'get_series', 'get_series_categories'].includes(action || '') && !Array.isArray(body)) throw new Error(`The provider returned invalid ${action?.includes('vod') ? 'movie' : action?.includes('series') ? 'series' : 'live'} catalog data.`);
    if (action === 'get_series_info' && (!body || typeof body !== 'object' || !['info', 'episodes', 'seasons'].some(field => field in body))) throw new Error('The provider returned invalid series details.');
    if (!candidate && startedInGeneration === cacheGeneration) {
      for (const [oldKey, entry] of cache) if (entry.expires <= Date.now()) cache.delete(oldKey);
      cache.set(key, { value: body, expires: Date.now() + (TTL[action || ''] || 60_000) });
      // Browsing many shows must not retain every large response for six hours.
      const details = [...cache.keys()].filter(value => value.includes('action=get_series_info&'));
      if (details.length > 24) cache.delete(details[0]!);
    }
    return body;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('The IPTV provider timed out.');
    throw error;
  } finally { clearTimeout(timeout); }
  })();
  if (candidate) return task;
  pending.set(key, task);
  try { return await task; }
  finally { if (pending.get(key) === task) pending.delete(key); }
}

const clearListeners = new Set<() => void>();
/** Caches built on provider data elsewhere (the catalog indexes) are dropped together with this one. */
export function onXtreamCacheClear(listener: () => void) { clearListeners.add(listener); }
export function clearXtreamCache() { cacheGeneration += 1; cache.clear(); pending.clear(); for (const listener of clearListeners) listener(); }

/** The provider response for one action, unread: catalogs stream it instead of buffering it whole. */
export async function xtreamResponse(action: string, signal: AbortSignal): Promise<Response> {
  if (!allowedActions.has(action)) throw new Error('Unsupported provider action.');
  const config = getConfig();
  const url = normalizeBaseUrl(config.xtreamBaseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/player_api.php`;
  url.searchParams.set('username', config.xtreamUsername);
  url.searchParams.set('password', config.xtreamPassword);
  url.searchParams.set('action', action);
  const response = await fetch(url, { signal, headers: { accept: 'application/json', 'user-agent': 'VIDAA-IPTV/1.0' } });
  if (!response.ok || !response.body) throw new Error(`Provider returned HTTP ${response.status}.`);
  return response;
}

export function validateAccount(body: unknown): boolean {
  const root = body as Record<string, unknown> | null;
  const user = root?.user_info as Record<string, unknown> | undefined;
  if (!user) return false;
  const status = String(user.status || '').toLowerCase();
  return user.auth === 1 || user.auth === '1' || status === 'active';
}
