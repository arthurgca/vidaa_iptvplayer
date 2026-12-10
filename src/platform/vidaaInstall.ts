/**
 * Adds this hosted web app to the VIDAA launcher ("All apps"), so it opens as an app instead of a browser tab.
 *
 * VIDAA has no public install API. Its firmware keeps the launcher list in an `Appinfo.json` file that pages opened
 * in the TV browser can read and write through private bridges, which differ between OS generations:
 *   - VIDAA 9 (U09): `HiUtils_createRequest` (`installApplication`, or `fileWrite` on `websdk/Appinfo.json`);
 *   - VIDAA 5–8: `WebSDK_createFileRequest` (`websdk/Appinfo.json` mode 6, `launcher/Appinfo.json` mode 1);
 *   - older models: `Hisense.File` (`launcher/Appinfo.json` mode 1).
 * The order, paths, modes and entry fields follow the rules a community VIDAA app store uses on real TVs. Each
 * location is read, merged and written on its own, so the apps already installed there are kept, and a list that
 * cannot be read back as JSON is never overwritten.
 *
 * None of this exists in desktop browsers, where `installSupport()` reports `unsupported` and nothing is shown.
 */
import { LAUNCH_PARAMETER, LAUNCH_VALUE, installBridges as bridges, launchedFromLauncher, type Bridge } from './installBridge';

export { launchedFromLauncher };

export const APP_NAME = 'VIDAA IPTV';
/** The launcher identifies hosted apps by Id; the `_debug` suffix is the convention the launcher accepts for URL apps. */
export const APP_ID = 'VIDAA_IPTV_debug';
export const ICON_PATH = '/app-icon.png';
const PROMPT_STORAGE_KEY = 'vidaa-install-prompt';

interface Storage { bridge: Bridge; action: 'installApplication' | 'write'; path: string; mode: number }
export interface AppInfoEntry {
  Id: string; AppName: string; Title: string; URL: string; StartCommand: string;
  IconURL: string; Icon_96: string; Image: string; Thumb: string;
  Type: 'Browser'; InstallTime: string; RunTimes: number; StoreType: string; PreInstall: boolean;
}
type AppInfoList = { AppInfo: Array<Partial<AppInfoEntry>> };
export type InstallSupport = 'unsupported' | 'launched' | 'installed' | 'available';
/** `log` records every bridge call and what it answered, for the on-screen report. */
export interface InstallResult { ok: boolean; location?: string; attempts: string[]; log: string[] }
export interface InstallReport { support: InstallSupport; log: string[] }
type Log = (line: string) => void;

type HiUtilsResult = { ret?: boolean; msg?: string } | null | undefined;
interface VidaaGlobals {
  HiUtils_createRequest?: (action: string, request: unknown) => HiUtilsResult;
  WebSDK_createFileRequest?: (action: string, request: string) => unknown;
  Hisense?: { File?: { read?: (path: string, mode: number) => unknown; write?: (path: string, data: string, mode: number) => unknown } };
  Hisense_GetOSVersion?: () => unknown; Hisense_GetFirmWareVersion?: () => unknown;
  opera_omi?: { sendPlatformMessage?: (message: string) => unknown };
  omi_platform?: { sendPlatformMessage?: (message: string) => unknown };
  vowOS?: unknown; vowOSContext?: unknown;
}
const tv = () => window as unknown as VidaaGlobals;
const hisenseFile = () => { try { return tv().Hisense?.File; } catch { return undefined; } };
const silent: Log = () => undefined;

/** A bridge answer as one readable line: type, length and the start of the text. */
export function summarize(value: unknown, max = 120): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  let text: string;
  try { text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value); } catch { text = String(value); }
  text = text.replace(/\s+/g, ' ');
  const kind = typeof value === 'string' ? `string(${value.length})` : typeof value;
  return `${kind} ${text.length > max ? `${text.slice(0, max)}…` : text}`;
}
const failure = (error: unknown) => error instanceof Error ? `${error.name}: ${error.message}` : String(error);
const call = <T>(read: () => T): string => { try { return summarize(read(), 60); } catch (error) { return `throws ${failure(error)}`; } };

/** Every launcher list this TV exposes, in the order a real install is attempted. */
function storages(): Storage[] {
  const plan: Storage[] = [];
  for (const bridge of bridges()) {
    if (bridge === 'HiUtils') plan.push(
      { bridge, action: 'installApplication', path: 'websdk/Appinfo.json', mode: 6 },
      { bridge, action: 'write', path: 'websdk/Appinfo.json', mode: 6 },
      { bridge, action: 'write', path: 'launcher/Appinfo.json', mode: 1 });
    if (bridge === 'WebSDK') plan.push(
      { bridge, action: 'write', path: 'websdk/Appinfo.json', mode: 6 },
      { bridge, action: 'write', path: 'launcher/Appinfo.json', mode: 1 });
    if (bridge === 'Hisense.File') plan.push({ bridge, action: 'write', path: 'launcher/Appinfo.json', mode: 1 });
  }
  return plan;
}
const describe = (storage: Storage) => `${storage.bridge} ${storage.action === 'installApplication' ? 'installApplication' : `${storage.path} mode ${storage.mode}`}`;
const where = (storage: Storage) => `${storage.bridge} ${storage.path} mode ${storage.mode}`;

/** What the TV exposes: enough to tell which firmware generation and which bridges are in play. */
function environment(log: Log) {
  log(`page: ${location.href}`);
  log(`userAgent: ${navigator.userAgent}`);
  log(`Hisense_GetOSVersion: ${typeof tv().Hisense_GetOSVersion === 'function' ? call(() => tv().Hisense_GetOSVersion!()) : 'absent'}`);
  log(`Hisense_GetFirmWareVersion: ${typeof tv().Hisense_GetFirmWareVersion === 'function' ? call(() => tv().Hisense_GetFirmWareVersion!()) : 'absent'}`);
  const file = hisenseFile();
  log(`bridges: HiUtils_createRequest=${typeof tv().HiUtils_createRequest}, WebSDK_createFileRequest=${typeof tv().WebSDK_createFileRequest}, Hisense.File=${typeof file}${file ? ` (read=${typeof file.read}, write=${typeof file.write})` : ''}`);
  log(`launcher refresh: opera_omi=${typeof tv().opera_omi}, omi_platform=${typeof tv().omi_platform}, vowOS=${typeof tv().vowOS}, vowOSContext=${typeof tv().vowOSContext}, navigator.appIdentifier=${call(() => (navigator as Navigator & { appIdentifier?: unknown }).appIdentifier)}`);
  log(`usable bridges: ${bridges().join(', ') || 'none'}`);
}

/** Raw file text, `''` when the file is missing or empty, `undefined` when the bridge failed. */
function readRaw(storage: Storage, log: Log): string | undefined {
  try {
    if (storage.bridge === 'HiUtils') {
      const result = tv().HiUtils_createRequest!('fileRead', { path: storage.path, mode: storage.mode });
      log(`  read: HiUtils fileRead → ${summarize(result)}`);
      return result?.ret ? String(result.msg ?? '') : '';
    }
    if (storage.bridge === 'WebSDK') {
      const raw = tv().WebSDK_createFileRequest!('read', JSON.stringify({ path: storage.path, mode: storage.mode }));
      log(`  read: WebSDK read → ${summarize(raw)}`);
      return raw === null || raw === undefined ? '' : String(raw);
    }
    const raw = hisenseFile()!.read!(storage.path, storage.mode);
    log(`  read: Hisense.File.read → ${summarize(raw)}`);
    return raw === null || raw === undefined ? '' : String(raw);
  } catch (error) { log(`  read: throws ${failure(error)}`); return undefined; }
}

const names = (list: AppInfoList) => list.AppInfo.map(entry => entry.AppName || entry.Title || entry.Id || '?').join(', ');

/**
 * The list at one location: empty when there is no file yet, `undefined` when its content is unknown (a bridge
 * failure, or text that is not an AppInfo list), so it is left alone rather than replaced with a list of one.
 */
function readList(storage: Storage, log: Log = silent): AppInfoList | undefined {
  const raw = readRaw(storage, log);
  if (raw === undefined) return undefined;
  const text = raw.trim();
  // Missing files come back as an empty string, "null", or a failure message ("read fail") depending on the firmware.
  if (!text || text === 'null' || text === 'undefined' || !text.startsWith('{') && /fail|error/i.test(text)) { log('  list: no file yet (treated as empty)'); return { AppInfo: [] }; }
  try {
    const data = JSON.parse(text) as Partial<AppInfoList>;
    if (Array.isArray(data?.AppInfo)) { log(`  list: ${data.AppInfo.length} app(s)${data.AppInfo.length ? `: ${names(data as AppInfoList)}` : ''}`); return data as AppInfoList; }
    log('  list: JSON without an AppInfo array; left untouched');
  } catch (error) { log(`  list: not JSON (${failure(error)}); left untouched`); }
  return undefined;
}

function write(storage: Storage, list: AppInfoList, log: Log): boolean {
  const data = JSON.stringify(list);
  try {
    if (storage.bridge === 'HiUtils') {
      const result = storage.action === 'installApplication'
        ? tv().HiUtils_createRequest!('installApplication', data)
        : tv().HiUtils_createRequest!('fileWrite', { path: storage.path, mode: storage.mode, writedata: data });
      log(`  write: HiUtils ${storage.action === 'installApplication' ? 'installApplication' : 'fileWrite'} → ${summarize(result)}`);
      return Boolean(result?.ret);
    }
    if (storage.bridge === 'WebSDK') {
      const raw = tv().WebSDK_createFileRequest!('write', JSON.stringify({ path: storage.path, mode: storage.mode, writedata: data }));
      log(`  write: WebSDK write → ${summarize(raw)}`);
      const result = String(raw ?? '').toLowerCase();
      return result.includes('success') || result.includes('ok') || result === 'true';
    }
    // Hisense.File.write returns nothing useful; only an exception means failure.
    const raw = hisenseFile()!.write!(storage.path, data, storage.mode);
    log(`  write: Hisense.File.write → ${summarize(raw)}`);
    return true;
  } catch (error) { log(`  write: throws ${failure(error)}`); return false; }
}

/** The address the launcher opens: this server as the TV reached it, marked as a launcher start. */
export function appUrl(location: Pick<Location, 'origin'> = window.location) {
  return `${location.origin}/?${LAUNCH_PARAMETER}=${LAUNCH_VALUE}`;
}

const sameApp = (entry: Partial<AppInfoEntry>, url: string) => {
  if (entry.Id === APP_ID) return true;
  try {
    const installed = new URL(String(entry.URL || entry.StartCommand || '')), ours = new URL(url);
    return installed.origin === ours.origin && installed.pathname === ours.pathname;
  } catch { return false; }
};

/** Whether an entry opens this server: only then does the launcher tile work. */
const opensHere = (entry: Partial<AppInfoEntry>, url: string) => {
  try { return new URL(String(entry.URL || entry.StartCommand || '')).origin === new URL(url).origin; } catch { return false; }
};
const entryUrl = (entry: Partial<AppInfoEntry>) => String(entry.URL || entry.StartCommand || '');

export function appEntry(url = appUrl(), now = new Date()): AppInfoEntry {
  const icon = new URL(ICON_PATH, url).href;
  return {
    Id: APP_ID, AppName: APP_NAME, Title: APP_NAME, URL: url, StartCommand: url,
    // The launcher downloads the icon itself, outside the page, so it must be an absolute URL the TV can reach.
    IconURL: icon, Icon_96: icon, Image: icon, Thumb: icon,
    Type: 'Browser', InstallTime: now.toISOString().slice(0, 10), RunTimes: 0,
    StoreType: bridges().includes('HiUtils') ? 'custom' : 'store', PreInstall: false
  };
}

function findInstalled(url: string, log: Log) {
  let found = false;
  // installApplication shares its list with the websdk fileWrite location, so each file is read once.
  const seen = new Set<string>();
  for (const storage of storages()) {
    if (seen.has(where(storage))) continue;
    seen.add(where(storage));
    log(`${where(storage)}:`);
    const entry = readList(storage, log)?.AppInfo.find(item => sameApp(item, url));
    if (!entry) continue;
    // An entry saved from another server address (an old IP, a dev machine) gives a dead tile: offer to fix it.
    if (opensHere(entry, url)) { log(`  → this app is listed here (${entry.AppName || entry.Id}, ${entryUrl(entry)})`); found = true; }
    else log(`  → listed for ANOTHER address (${entryUrl(entry)}); not counted as installed, installing again points it to ${new URL(url).origin}`);
  }
  return found;
}

export function isInstalled(url = appUrl()) { return findInstalled(url, silent); }

/** The first-use decision, with the reasoning behind it. */
export function installReport(): InstallReport {
  const log: string[] = [], add: Log = line => { log.push(line); };
  add(`check at ${new Date().toISOString()}`);
  environment(add);
  if (launchedFromLauncher()) { add('result: launched from the TV launcher (?source=vidaa-app)'); return { support: 'launched', log }; }
  if (!storages().length) { add('result: no install bridge in this browser'); return { support: 'unsupported', log }; }
  const installed = findInstalled(appUrl(), add);
  add(`result: ${installed ? 'already installed' : 'not installed'}`);
  return { support: installed ? 'installed' : 'available', log };
}

export function installSupport(): InstallSupport {
  if (launchedFromLauncher()) return 'launched';
  if (!storages().length) return 'unsupported';
  return isInstalled() ? 'installed' : 'available';
}

/** Asks the launcher to reload its list, so the new tile can appear without restarting the TV. Best effort. */
function refreshLauncher(entry: AppInfoEntry, log: Log) {
  const allApps = { type: 'APPMessage', source: 'browser', startAppType: 2, param: { event: 'AllAppsUpdate', SubModuleName: 'AllApps', startFrom: 'vidaastore' } };
  const appState = { type: 'APPMessage', MsgType: 'appControl', action: 'updateAppState', source: 'browser', startAppType: 2, param: {
    event: 'AllAppsUpdate', SubModuleName: 'AllApps', startFrom: '',
    appInfo: { action: 'install', Id: entry.Id, Title: entry.Title, URL: entry.URL, Image: entry.Image, StoreType: entry.StoreType, provider: '', configUrl: '', configUrlDownload: 0, mediaId: 0, subCategory: '', categoryName: '' }
  } };
  for (const [channel, message] of [['opera_omi', allApps], ['omi_platform', appState]] as const) {
    const send = tv()[channel]?.sendPlatformMessage;
    if (typeof send !== 'function') { log(`refresh: ${channel}.sendPlatformMessage absent`); continue; }
    try { log(`refresh: ${channel}.sendPlatformMessage → ${summarize(send.call(tv()[channel], JSON.stringify(message)), 60)}`); }
    catch (error) { log(`refresh: ${channel}.sendPlatformMessage throws ${failure(error)}`); }
  }
}

/** Adds (or updates) this app in the first launcher list that accepts the write. */
export function installApp(url = appUrl()): InstallResult {
  const entry = appEntry(url), attempts: string[] = [], log: string[] = [], add: Log = line => { log.push(line); };
  add(`install at ${new Date().toISOString()}`);
  environment(add);
  add(`entry: Id=${entry.Id}, URL=${entry.URL}, icon=${entry.IconURL}, StoreType=${entry.StoreType}`);
  for (const storage of storages()) {
    add(`${describe(storage)}:`);
    const list = readList(storage, add);
    if (!list) { attempts.push(`${describe(storage)}: unreadable, skipped`); add('  → skipped: the current list could not be read'); continue; }
    // Replace an earlier entry of this app (for example one saved under an old server address) instead of duplicating it.
    const next = { ...list, AppInfo: [...list.AppInfo.filter(item => !sameApp(item, url)), entry] };
    if (!write(storage, next, add)) { attempts.push(`${describe(storage)}: write failed`); add('  → failed'); continue; }
    attempts.push(`${describe(storage)}: ok`);
    add('  → accepted; reading back:');
    const saved = readList(storage, add);
    const savedEntry = saved?.AppInfo.find(item => sameApp(item, url));
    add(`  → read back: ${savedEntry ? `entry opens ${entryUrl(savedEntry)}${entryUrl(savedEntry) === url ? ' (as written)' : ' (NOT the address written)'}` : 'entry NOT in the list'}`);
    refreshLauncher(entry, add);
    add(`result: installed through ${describe(storage)}`);
    return { ok: true, location: describe(storage), attempts, log };
  }
  add(storages().length ? 'result: every location refused' : 'result: no install bridge in this browser');
  return { ok: false, attempts, log };
}

export function promptDismissed() {
  try { return localStorage.getItem(PROMPT_STORAGE_KEY) === 'never'; } catch { return false; }
}
export function dismissPrompt() {
  try { localStorage.setItem(PROMPT_STORAGE_KEY, 'never'); } catch { /* storage may be disabled on the TV */ }
}

/** Whether the first-use install screen should be shown before the app starts. */
export function shouldOfferInstall() {
  return !promptDismissed() && installSupport() === 'available';
}
