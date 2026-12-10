import type { Language } from '../i18n';
import { clearEpgCache } from './epg';
import type { HomeCatalog, HomeConfiguration } from '../homePreferences';
import type { AppConfig, Category, Channel, EpgNow, Favorite, HistoryItem, MediaKind, MovieSort, Page, VodItem, GuidePage, SeriesInfo } from '../types';

export type LiveFormat = AppConfig['preferredLiveFormat'];
export interface AppStatus { version: string; configured: boolean; language: Language; languageConfigured: boolean; autoplayLive: boolean; preferredLiveFormat?: LiveFormat; home?: HomeConfiguration }
export interface LiveSelection { channel?: Channel; offset: number; channels: Channel[] }

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, headers: { 'content-type': 'application/json', ...options?.headers } });
  const body = response.status === 204 ? undefined : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string })?.error || `Request failed (${response.status})`);
  return body as T;
}

const query = (values: Record<string, string | number | undefined>) => {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => { if (value !== undefined && value !== '') params.set(key, String(value)); });
  return params.toString();
};

// Six small windows, never the entire catalog on the television. Share in-flight reads.
const movieWindows = new Map<string, { expires: number; value: Promise<Page<VodItem>> }>();
let liveCatalog: { expires: number; value: Promise<Channel[]> } | undefined;
type Cached<T> = { expires: number; value: Promise<T> } | undefined;
const categoryLists: Record<'live' | 'vod' | 'series', Cached<Category[]>> = { live: undefined, vod: undefined, series: undefined };
export function clearMovieWindows() { movieWindows.clear(); seriesWindows.clear(); seriesDetails.clear(); seriesDetailsPending.clear(); homePreviews.clear(); liveCatalog = undefined; categoryLists.live = categoryLists.vod = categoryLists.series = undefined; }

/** The server's live delivery preference, so the player knows whether a live session is HLS (hls.js) or MPEG-TS. */
let preferredLiveFormat: LiveFormat = 'auto';
export const liveFormat = () => preferredLiveFormat;
const rememberLiveFormat = (value: LiveFormat | undefined) => { if (value === 'auto' || value === 'hls' || value === 'ts') preferredLiveFormat = value; };
const homePreviews = new Map<string, { expires: number; value: Promise<HomeCatalog> }>();
function homeCatalog(kind: 'movies' | 'series', provider: string, selection: string[]) {
  const key = JSON.stringify([provider, kind, selection]);
  const hit = homePreviews.get(key); if (hit && hit.expires > Date.now()) return hit.value;
  const value = request<HomeCatalog>(`/api/home/catalog/${kind}?${query({ provider })}`).then(result => {
    if (result.failed && homePreviews.get(key)?.value === value) homePreviews.delete(key);
    return result;
  });
  const entry = { expires: Date.now() + 5 * 60_000, value }; homePreviews.set(key, entry);
  if (homePreviews.size > 4) homePreviews.delete(homePreviews.keys().next().value!);
  void value.catch(() => { if (homePreviews.get(key) === entry) homePreviews.delete(key); });
  return value;
}
function fullLiveCatalog() {
  if (liveCatalog && liveCatalog.expires > Date.now()) return liveCatalog.value;
  const entry = { expires: Date.now() + 5 * 60_000, value: request<Channel[]>('/api/xtream/live/catalog') };
  liveCatalog = entry;
  void entry.value.catch(() => { if (liveCatalog === entry) liveCatalog = undefined; });
  return entry.value;
}
/** Five-minute shared category lists; Settings and the catalog screens reuse one request per kind. */
function categoryList(kind: 'live' | 'vod' | 'series') {
  const hit = categoryLists[kind];
  if (hit && hit.expires > Date.now()) return hit.value;
  const entry = { expires: Date.now() + 5 * 60_000, value: request<Category[]>(kind === 'live' ? '/api/xtream/categories/live' : `/api/xtream/${kind}/categories`) };
  categoryLists[kind] = entry;
  void entry.value.catch(() => { if (categoryLists[kind] === entry) categoryLists[kind] = undefined; });
  return entry.value;
}
async function catalogMutation<T>(operation: Promise<T>) { const result = await operation; clearMovieWindows(); clearEpgCache(); return result; }
const seriesWindows = new Map<string, { expires: number; value: Promise<Page<VodItem>> }>();
const seriesDetails = new Map<string, { expires: number; value: Promise<SeriesInfo> }>();
const seriesDetailsPending = new Map<string, Promise<SeriesInfo>>();

function catalogWindow(kind: 'vod' | 'series', categoryId = '', offset = 0, search = '', anchor = '', sort: MovieSort = 'added-desc') {
  const windows = kind === 'vod' ? movieWindows : seriesWindows;
  const key = query({ category_id: categoryId, offset, limit: 120, search, anchor, sort });
  const hit = windows.get(key);
  if (hit && hit.expires > Date.now()) { windows.delete(key); windows.set(key, hit); return hit.value; }
  const value = request<Page<VodItem>>(`/api/xtream/${kind}/catalog?${key}`).then(page => {
    // An older backend can interpret /series/catalog as a series ID and return
    // {item, episodes} with HTTP 200. Never cache or render that as a catalog.
    if (!page || !Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0
      || !Number.isSafeInteger(page.offset) || page.offset < 0) throw new Error('Invalid catalog response. Restart the IPTV backend and try again.');
    return page;
  });
  const entry = { expires: Date.now() + 5 * 60_000, value }; windows.set(key, entry);
  if (windows.size > 6) windows.delete(windows.keys().next().value!);
  void value.catch(() => { if (windows.get(key) === entry) windows.delete(key); });
  return value;
}

export const api = {
  status: async () => { const status = await request<AppStatus>('/api/status'); rememberLiveFormat(status.preferredLiveFormat); return status; },
  config: () => request<AppConfig>('/api/config'),
  saveConfig: async (value: Partial<AppConfig>) => {
    const result = await request<AppConfig>('/api/config', { method: 'PUT', body: JSON.stringify(value) });
    rememberLiveFormat(result?.preferredLiveFormat);
    if (['xtreamBaseUrl', 'xtreamUsername', 'xtreamPassword'].some(key => key in value)) { clearMovieWindows(); clearEpgCache(); }
    if ('homePreferences' in value) homePreviews.clear();
    return result;
  },
  homeCatalog,
  testConfig: (value: Partial<AppConfig>) => request<{ ok: boolean; message: string }>('/api/config/test', { method: 'POST', body: JSON.stringify(value) }),
  /** Best effort: a TV install report the server keeps for `GET /api/install-log`. */
  installLog: (kind: 'check' | 'install', ok: boolean, lines: string[]) => request<void>('/api/install-log', { method: 'POST', body: JSON.stringify({ kind, ok, lines }) }).catch(() => undefined),
  refresh: () => catalogMutation(request<{ ok: boolean }>('/api/refresh', { method: 'POST' })),
  clearData: () => catalogMutation(request<AppConfig>('/api/data', { method: 'DELETE' })),
  clearAllData: () => catalogMutation(request<AppConfig>('/api/data/all', { method: 'DELETE' })),
  liveCategories: () => categoryList('live'),
  liveCatalog: fullLiveCatalog,
  liveSelection: () => request<LiveSelection>('/api/live/selection'),
  vodCategories: () => categoryList('vod'),
  movieWindow: (category = '', offset = 0, search = '', anchor = '', sort: MovieSort = 'added-desc') => catalogWindow('vod', category, offset, search, anchor, sort),
  seriesWindow: (category = '', offset = 0, search = '', anchor = '', sort: MovieSort = 'added-desc') => catalogWindow('series', category, offset, search, anchor, sort),
  vodInfo: (id: string) => request<VodItem>(`/api/xtream/vod/${encodeURIComponent(id)}`),
  seriesCategories: () => categoryList('series'),
  seriesInfo: (id: string) => {
    const pending = seriesDetailsPending.get(id); if (pending) return pending;
    const hit = seriesDetails.get(id);
    if (hit && hit.expires > Date.now()) { seriesDetails.delete(id); seriesDetails.set(id, hit); return hit.value; }
    seriesDetails.delete(id);
    const value: Promise<SeriesInfo> = request<SeriesInfo>(`/api/xtream/series/${encodeURIComponent(id)}`).then(data => {
      // An invalidation can occur while a provider response is still in flight.
      if (seriesDetailsPending.get(id) === value) {
        seriesDetailsPending.delete(id);
        seriesDetails.set(id, { expires: Date.now() + 5 * 60_000, value });
        if (seriesDetails.size > 8) seriesDetails.delete(seriesDetails.keys().next().value!);
      }
      return data;
    }, error => { if (seriesDetailsPending.get(id) === value) seriesDetailsPending.delete(id); throw error; });
    seriesDetailsPending.set(id, value);
    return value;
  },
  epg: (channelId: string, signal?: AbortSignal) => request<EpgNow>(`/api/epg/${encodeURIComponent(channelId)}`, signal ? { signal } : undefined),
  guide: (start: number, offset = 0, categoryId = '', search = '') => request<GuidePage>(`/api/guide?${query({ start, offset, category_id: categoryId, search })}`),
  favorites: () => request<Favorite[]>('/api/favorites'),
  favorite: (value: Omit<Favorite, 'addedAt'>) => request<Favorite>('/api/favorites', { method: 'PUT', body: JSON.stringify(value) }),
  unfavorite: (type: string, id: string) => request<void>(`/api/favorites/${type}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  moveFavorite: (type: string, id: string, direction: number) => request<Favorite[]>('/api/favorites/move', { method: 'POST', body: JSON.stringify({ type, id, direction }) }),
  history: () => request<HistoryItem[]>('/api/history'),
  historyVersion: () => request<number>('/api/history/version'),
  clearHistory: () => request<void>('/api/history', { method: 'DELETE' }),
  forget: (type: string, id: string) => request<void>(`/api/history/${type}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  watched: async (value: Omit<HistoryItem, 'watchedAt'> & { historyVersion?: Promise<number> | number }, keepalive = false) => {
    const historyVersion = await value.historyVersion;
    return request<HistoryItem>('/api/history', { method: 'POST', body: JSON.stringify({ ...value, historyVersion }), keepalive });
  },
  playUrl: (kind: MediaKind, id: string, extension?: string) => `/api/play/${kind}/${encodeURIComponent(id)}${extension ? `?ext=${encodeURIComponent(extension)}` : ''}`
};
