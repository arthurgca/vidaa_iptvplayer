import { configUpdate } from './configValidation.js';
import { addReport, cspViolation, parseReport, reportText } from './installLog.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearIptvConfig, initConfig, getConfig, languageConfigured, publicConfig, saveConfig } from './config.js';
import { clearEpg, epgForChannel, epgStatus, initEpg, refreshEpg } from './epg/service.js';
import { guidePage } from './guide.js';
import { gzipResponses } from './http/compression.js';
import { clearPlaybackTokens, playbackTarget, proxyMedia } from './play/proxy.js';
import { initStore, library } from './store.js';
import { liveSelection } from './liveSelection.js';
import type { Category, Favorite, HistoryItem } from './types.js';
import { APP_VERSION } from './version.js';
import { clearXtreamCache, liveExtension, streamUrl, validateAccount, xtream } from './xtream/client.js';
import { normalizeCategories, normalizeSeriesInfo, normalizeVodInfo } from './xtream/normalizer.js';
import { liveCatalog, movieCatalog, seriesCatalog } from './xtream/catalogs.js';
import { LiveIndex } from './xtream/liveIndex.js';
import { MovieIndex } from './xtream/movieIndex.js';
import { homeCategoryRows } from './homeCatalog.js';

await initConfig();
await initStore();
await initEpg();

/** With the 4B proxy every playback byte comes from this origin, so media and connections stay on 'self'. */
// VIDAA's own JavaScript bridges run inside the page: on VIDAA 9, HiUtils_createRequest (launcher install, OS
// version) is a synchronous XHR to the TV's local services at http://localhost:9009, and vowOS may open other local
// ports. connect-src must allow loopback or the TV rejects them with a NetworkError. Violations are reported to the
// install log, so a firmware needing something else shows up there.
const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src * data:; media-src 'self' blob:; "
  + "connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; worker-src 'self' blob:; report-uri /api/csp-report";

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  // Static assets set their own caching below; only API answers and the HTML shell are never stored.
  if (req.path.startsWith('/api/') || req.path === '/health') res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(gzipResponses());

const asyncRoute = (handler: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };
const stringParam = (value: unknown) => typeof value === 'string' ? value : '';

async function categories(kind: 'live' | 'vod' | 'series'): Promise<Category[]> {
  if (library.contentCleared()) return [];
  const actions = { live: 'get_live_categories', vod: 'get_vod_categories', series: 'get_series_categories' } as const;
  return normalizeCategories(await xtream(actions[kind]));
}

async function live(): Promise<LiveIndex> {
  return library.contentCleared() ? LiveIndex.of([]) : liveCatalog();
}

/** The shared, streamed movie/series indexes (see xtream/catalogs.ts). */
const catalog = async (kind: 'movies' | 'series'): Promise<MovieIndex> => library.contentCleared() ? new MovieIndex([], kind) : kind === 'movies' ? movieCatalog() : seriesCatalog();

app.get('/health', (_req, res) => res.json({ status: 'ok', version: APP_VERSION }));
app.get('/api/status', (_req, res) => {
  const config = publicConfig();
  res.json({ version: APP_VERSION, configured: config.configured, language: config.language, preferredLiveFormat: config.preferredLiveFormat, languageConfigured: languageConfigured(), autoplayLive: config.autoplayLive, home: { homeProviderKey: config.homeProviderKey, homePreferences: config.homePreferences }, epg: epgStatus() });
});
app.get('/api/live/selection', asyncRoute(async (_req, res) => {
  res.json(liveSelection((await live()).items, library.history(), getConfig().rememberLastChannel));
}));
app.get('/api/config', (_req, res) => res.json(publicConfig()));
app.get('/api/home/catalog/:kind', asyncRoute(async (req, res) => {
  const kind = req.params.kind;
  if (kind !== 'movies' && kind !== 'series') { res.status(404).end(); return; }
  const config = publicConfig();
  if (req.query.provider !== config.homeProviderKey) { res.status(409).json({ error: 'Provider changed. Reopen Home.' }); return; }
  const selected = kind === 'movies' ? config.homePreferences?.movieCategoryIds : config.homePreferences?.seriesCategoryIds;
  if (!selected?.length || library.contentCleared()) { res.json({ rows: [], failed: false }); return; }
  const [categoryResult, catalogResult] = await Promise.allSettled([
    categories(kind === 'movies' ? 'vod' : 'series'),
    catalog(kind)
  ]);
  if (publicConfig().homeProviderKey !== config.homeProviderKey) { res.status(409).json({ error: 'Provider changed. Reopen Home.' }); return; }
  if (categoryResult.status === 'rejected' || catalogResult.status === 'rejected') { res.json({ rows: [], failed: true }); return; }
  const index = catalogResult.value;
  res.json({ rows: homeCategoryRows(index, categoryResult.value, selected), failed: false });
}));
app.put('/api/config', asyncRoute(async (req, res) => {
  const update = configUpdate(req.body);
  const previous = getConfig() as unknown as Record<string, unknown>;
  const providerChanged = ['xtreamBaseUrl', 'xtreamUsername', 'xtreamPassword'].some((key) => key in update && update[key as keyof typeof update] !== previous[key]);
  const config = await saveConfig(update);
  // Saving a preference such as the language alone must not throw away a warm catalog or re-download the EPG.
  const touches = (...keys: string[]) => keys.some((key) => key in update);
  if (touches('xtreamBaseUrl', 'xtreamUsername', 'xtreamPassword')) { clearXtreamCache(); clearPlaybackTokens(); }
  if (providerChanged) await library.restoreContent();
  if (touches('xmltvUrl', 'epgRefreshHours') && config.xmltvUrl) void refreshEpg(true).catch(() => undefined);
  res.json(publicConfig(config));
}));
app.post('/api/config/test', asyncRoute(async (req, res) => {
  try {
    const current = { ...getConfig(), ...configUpdate(req.body) };
    const { xtreamBaseUrl: baseUrl, xtreamUsername: username, xtreamPassword: password } = current;
    if (!baseUrl || !username || !password) { res.status(400).json({ error: 'missing' }); return; }
    const body = await xtream(undefined, {}, { baseUrl, username, password });
    if (!validateAccount(body)) {
      const account = (body as { user_info?: { auth?: unknown } } | null)?.user_info;
      res.status(400).json({ error: account?.auth === 0 || account?.auth === '0' ? 'auth' : 'response' }); return;
    }
    res.json({ ok: true, message: 'connected' });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const code = message === 'The IPTV provider timed out.' ? 'timeout'
      : /HTTP (401|403)\b/.test(message) ? 'auth'
      : error instanceof SyntaxError ? 'response'
      : error instanceof TypeError && message === 'fetch failed' ? 'unreachable' : 'failed';
    res.status(400).json({ error: code });
  }
}));
app.post('/api/refresh', asyncRoute(async (_req, res) => {
  await library.restoreContent();
  clearXtreamCache(); await refreshEpg(true); res.json({ ok: true, epg: epgStatus() });
}));
app.delete('/api/data', asyncRoute(async (_req, res) => {
  clearXtreamCache(); clearPlaybackTokens();
  await Promise.all([clearEpg(), library.clear()]);
  res.json(publicConfig());
}));
app.delete('/api/data/all', asyncRoute(async (_req, res) => {
  await clearIptvConfig();
  clearXtreamCache(); clearPlaybackTokens();
  await Promise.all([clearEpg(), library.clear()]);
  res.json(publicConfig());
}));

app.get('/api/xtream/categories/live', asyncRoute(async (_req, res) => res.json(await categories('live'))));
// Full normalized catalog for local filtering/virtualization, serialized once per provider response.
app.get('/api/xtream/live/catalog', asyncRoute(async (_req, res) => { res.type('json').send((await live()).json()); }));
app.get('/api/xtream/vod/categories', asyncRoute(async (_req, res) => res.json(await categories('vod'))));
// Local windows over one cached Xtream response; never forward offset/limit to the provider.
const catalogPage = (kind: 'movies' | 'series') => asyncRoute(async (req, res) => {
  const index = await catalog(kind); const sort = stringParam(req.query.sort) || 'added-desc';
  await index.prepare(sort); // a first sort of a large catalog is built in slices, not in one blocking call
  res.json(index.page(stringParam(req.query.category_id), stringParam(req.query.search), Number(req.query.offset) || 0, Number(req.query.limit) || 120, stringParam(req.query.anchor), sort));
});
app.get('/api/xtream/vod/catalog', catalogPage('movies'));
app.get('/api/xtream/vod/:id', asyncRoute(async (req, res) => {
  if (library.contentCleared()) { res.status(404).end(); return; }
  const id = stringParam(req.params.id);
  const fallback = (await catalog('movies').catch(() => undefined))?.getById(id);
  res.json(normalizeVodInfo(await xtream('get_vod_info', { vod_id: id }), fallback));
}));
app.get('/api/xtream/series/categories', asyncRoute(async (_req, res) => res.json(await categories('series'))));
app.get('/api/xtream/series/catalog', catalogPage('series'));
app.get('/api/xtream/series/:id', asyncRoute(async (req, res) => {
  if (library.contentCleared()) { res.status(404).end(); return; }
  const id = stringParam(req.params.id);
  const fallback = (await catalog('series').catch(() => undefined))?.getById(id);
  res.json(normalizeSeriesInfo(await xtream('get_series_info', { series_id: id }), id, fallback));
}));
app.get('/api/epg/:channelId', asyncRoute(async (req, res) => {
  const item = (await live()).get(stringParam(req.params.channelId));
  if (!item) { res.status(404).json({ error: 'Channel not found.' }); return; }
  res.json(await epgForChannel(item));
}));

app.get('/api/guide', asyncRoute(async (req, res) => {
  const index = await live(); const started = performance.now();
  const page = await guidePage(index, { start: req.query.start, offset: req.query.offset, category: stringParam(req.query.category_id), search: stringParam(req.query.search) });
  // Server-side cost of a guide page, excluding the (cached) catalog load; visible in browser dev tools.
  res.setHeader('Server-Timing', `guide;dur=${(performance.now() - started).toFixed(3)}`);
  res.json(page);
}));

app.get('/api/favorites', (_req, res) => res.json(library.favorites()));
app.post('/api/favorites/move', asyncRoute(async (req, res) => {
  const { type, id, direction } = req.body || {};
  if (!['live', 'movie', 'series'].includes(type) || typeof id !== 'string' || ![-1, 1].includes(direction)) { res.status(400).json({ error: 'Invalid favorite move.' }); return; }
  res.json(await library.moveFavorite(type, id, direction));
}));
app.put('/api/favorites', asyncRoute(async (req, res) => {
  const favorite = req.body as Favorite;
  if (!['live','movie','series'].includes(favorite.type) || !favorite.id || !favorite.item) throw new Error('Invalid favorite.');
  res.json(await library.favorite({ ...favorite, addedAt: Date.now() }));
}));
app.delete('/api/favorites/:type/:id', asyncRoute(async (req, res) => { await library.unfavorite(stringParam(req.params.type), stringParam(req.params.id)); res.status(204).end(); }));
app.get('/api/history', (_req, res) => res.json(library.history()));
app.get('/api/history/version', (_req, res) => res.json(library.historyVersion()));
app.delete('/api/history', asyncRoute(async (_req, res) => {
  await library.clearHistory();
  res.status(204).end();
}));
app.delete('/api/history/:type/:id', asyncRoute(async (req, res) => {
  await library.forget(stringParam(req.params.type), stringParam(req.params.id));
  res.status(204).end();
}));
app.post('/api/install-log', asyncRoute(async (req, res) => {
  const report = parseReport(req.body, String(req.headers['user-agent'] ?? ''));
  if (!report) { res.status(400).json({ error: 'Invalid install report.' }); return; }
  await addReport(report);
  res.status(204).end();
}));
// Browsers post CSP violations with their own media types, so this route parses them itself.
app.post('/api/csp-report', express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '16kb' }), asyncRoute(async (req, res) => {
  const report = cspViolation(req.body, String(req.headers['user-agent'] ?? ''));
  if (report) await addReport(report);
  res.status(204).end();
}));
app.get('/api/install-log', asyncRoute(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.type('text/plain; charset=utf-8').send(await reportText());
}));
app.post('/api/history', asyncRoute(async (req, res) => {
  const { historyVersion, ...item } = req.body as HistoryItem & { historyVersion?: number };
  if (!['live','movie','series'].includes(item.type) || !item.id || !item.item) throw new Error('Invalid history item.');
  const position = Number(item.position); const duration = Number(item.duration);
  const checkpointAt = Number(item.checkpointAt);
  res.json(await library.watched({ ...item, checkpointAt: Number.isFinite(checkpointAt) && checkpointAt > 0 ? checkpointAt : undefined, completed: item.completed === true, position: Number.isFinite(position) ? Math.max(0, position) : 0, duration: Number.isFinite(duration) ? Math.max(0, duration) : 0, watchedAt: Date.now() }, historyVersion));
}));

// Option 4B: every stream, playlist and segment passes through this server; the TV never receives provider URLs.
app.get('/api/play/hls/:token', (req, res) => {
  const target = library.contentCleared() ? undefined : playbackTarget(stringParam(req.params.token));
  if (!target) { res.status(404).end(); return; }
  void proxyMedia(req, res, target);
});
app.get('/api/play/:kind/:id', asyncRoute(async (req, res) => {
  if (library.contentCleared()) { res.status(404).end(); return; }
  const kind = stringParam(req.params.kind);
  if (kind !== 'live' && kind !== 'movie' && kind !== 'series') { res.status(404).end(); return; }
  const id = stringParam(req.params.id);
  const requested = stringParam(req.query.ext).toLowerCase();
  let extension = /^[a-z0-9]{1,5}$/.test(requested) ? requested : undefined;
  if (kind === 'live') extension = liveExtension(extension, extension ? undefined : (await live().catch(() => undefined))?.get(id)?.extension);
  else if (!extension && kind === 'movie') extension = (await catalog('movies').catch(() => undefined))?.getById(id)?.extension;
  await proxyMedia(req, res, streamUrl(kind, id, extension), { manifest: extension === 'm3u8' });
}));
app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found.' }); });

const root = process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
// Hashed build assets never change: cache for a year. A missing hash is a 404, never the HTML shell.
app.use('/assets', express.static(path.join(root, 'assets'), { index: false, immutable: true, maxAge: '365d', fallthrough: false }));
app.use(express.static(root, { index: false, setHeaders: res => res.setHeader('Cache-Control', 'no-store') }));
app.get('*splat', (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.sendFile(path.join(root, 'index.html')); });

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status = Number((error as { status?: unknown })?.status);
  if (status >= 400 && status < 500) { if (!res.headersSent) res.status(status).end(); return; }
  if (res.headersSent) { res.destroy(); return; }
  const message = error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[provider]') : 'Unexpected server error.';
  if (process.env.NODE_ENV !== 'test') console.error(`[server] ${message}`);
  res.status(502).json({ error: message });
});

const port = Number(process.env.PORT) || 8080;
app.listen(port, '0.0.0.0', () => console.log(`VIDAA IPTV listening on port ${port}`));
