// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { APP_ID, appEntry, installReport, appUrl, dismissPrompt, installApp, installSupport, isInstalled, launchedFromLauncher, shouldOfferInstall } from '../src/platform/vidaaInstall';

const globals = ['HiUtils_createRequest', 'WebSDK_createFileRequest', 'Hisense', 'opera_omi', 'omi_platform'] as const;
const tv = window as unknown as Record<string, unknown>;
const url = appUrl();
const other = { Id: 'Other_debug', AppName: 'Other', Title: 'Other', URL: 'http://192.168.1.20:3000/', StartCommand: 'http://192.168.1.20:3000/' };

/** An in-memory firmware file system keyed by "path|mode", as the bridges address it. */
function files(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return { store, read: (path: string, mode: number) => store.get(`${path}|${mode}`), write: (path: string, mode: number, data: string) => { store.set(`${path}|${mode}`, data); } };
}
const list = (text: string | undefined) => (JSON.parse(text!) as { AppInfo: Array<{ Id: string; URL: string }> }).AppInfo;

beforeEach(() => { localStorage.clear(); history.replaceState(null, '', '/'); });
afterEach(() => { for (const name of globals) delete tv[name]; vi.restoreAllMocks(); });

it('stays out of the way in browsers without VIDAA bridges', () => {
  expect(installSupport()).toBe('unsupported');
  expect(shouldOfferInstall()).toBe(false);
  expect(installApp()).toMatchObject({ ok: false, attempts: [] });
  expect(installApp().log).toContain('result: no install bridge in this browser');
});

it('builds a launcher entry with an absolute icon and a launch marker', () => {
  const entry = appEntry('http://192.168.1.10:8080/?source=vidaa-app', new Date('2026-12-10T12:00:00Z'));
  expect(entry).toMatchObject({ Id: APP_ID, AppName: 'VIDAA IPTV', URL: 'http://192.168.1.10:8080/?source=vidaa-app', StartCommand: 'http://192.168.1.10:8080/?source=vidaa-app',
    IconURL: 'http://192.168.1.10:8080/app-icon.png', Icon_96: 'http://192.168.1.10:8080/app-icon.png', Type: 'Browser', InstallTime: '2026-12-10', PreInstall: false });
  expect(appUrl({ origin: 'http://192.168.1.10:8080' })).toBe('http://192.168.1.10:8080/?source=vidaa-app');
  history.replaceState(null, '', '/?source=vidaa-app');
  expect(launchedFromLauncher()).toBe(true);
  tv.Hisense = { File: { read: () => '', write: () => undefined } };
  expect(installSupport()).toBe('launched');
});

it('VIDAA 9: installs through HiUtils installApplication, keeping the apps already installed', () => {
  const fs = files({ 'websdk/Appinfo.json|6': JSON.stringify({ AppInfo: [other] }) });
  const calls: string[] = [];
  tv.HiUtils_createRequest = (action: string, request: { path: string; mode: number; writedata?: string } | string) => {
    calls.push(action);
    if (action === 'fileRead') { const text = fs.read((request as { path: string }).path, (request as { mode: number }).mode); return text === undefined ? { ret: false } : { ret: true, msg: text }; }
    if (action === 'installApplication') { fs.write('websdk/Appinfo.json', 6, request as string); return { ret: true }; }
    return { ret: false };
  };
  const refresh = vi.fn(); tv.opera_omi = { sendPlatformMessage: refresh };
  expect(installSupport()).toBe('available');
  expect(shouldOfferInstall()).toBe(true);
  const result = installApp();
  expect(result).toMatchObject({ ok: true, location: 'HiUtils installApplication' });
  expect(calls).toContain('installApplication');
  expect(list(fs.store.get('websdk/Appinfo.json|6')).map(entry => entry.Id)).toEqual(['Other_debug', APP_ID]);
  expect(JSON.parse(refresh.mock.calls[0]![0] as string)).toMatchObject({ type: 'APPMessage', param: { event: 'AllAppsUpdate' } });
  expect(installSupport()).toBe('installed');
});

it('VIDAA 5–8: falls back to the next WebSDK location when a write is refused', () => {
  const fs = files({ 'launcher/Appinfo.json|1': JSON.stringify({ AppInfo: [other] }) });
  tv.WebSDK_createFileRequest = (action: string, payload: string) => {
    const request = JSON.parse(payload) as { path: string; mode: number; writedata?: string };
    if (action === 'read') return fs.read(request.path, request.mode) ?? 'read fail';
    if (request.path === 'websdk/Appinfo.json') return 'write fail';
    fs.write(request.path, request.mode, request.writedata!); return 'success';
  };
  const result = installApp();
  expect(result.ok).toBe(true);
  expect(result.attempts).toEqual(['WebSDK websdk/Appinfo.json mode 6: write failed', 'WebSDK launcher/Appinfo.json mode 1: ok']);
  expect(list(fs.store.get('launcher/Appinfo.json|1')).map(entry => entry.Id)).toEqual(['Other_debug', APP_ID]);
  expect(isInstalled()).toBe(true);
});

it('never overwrites a launcher list it cannot read, and reports the failure', () => {
  const write = vi.fn();
  tv.Hisense = { File: { read: () => '{"AppInfo": [truncated', write } };
  const result = installApp();
  expect(result).toMatchObject({ ok: false, attempts: ['Hisense.File launcher/Appinfo.json mode 1: unreadable, skipped'] });
  expect(result.log.some(line => line.startsWith('  list: not JSON'))).toBe(true);
  expect(result.log).toContain('result: every location refused');
  expect(write).not.toHaveBeenCalled();
});

it('replaces an entry saved under an old server address instead of duplicating it', () => {
  const stale = { ...appEntry('http://10.0.0.5:8080/?source=vidaa-app'), Id: APP_ID };
  const fs = files({ 'launcher/Appinfo.json|1': JSON.stringify({ AppInfo: [stale, other] }) });
  tv.Hisense = { File: { read: (path: string, mode: number) => fs.read(path, mode), write: (path: string, data: string, mode: number) => fs.write(path, mode, data) } };
  // The stale entry opens a server that is gone, so the app does not count as installed and the offer returns…
  expect(installSupport()).toBe('available');
  expect(installReport().log).toContain(`  → listed for ANOTHER address (http://10.0.0.5:8080/?source=vidaa-app); not counted as installed, installing again points it to ${location.origin}`);
  // …and installing again moves the entry to this server.
  expect(installApp().ok).toBe(true);
  const apps = list(fs.store.get('launcher/Appinfo.json|1'));
  expect(apps.map(entry => entry.Id)).toEqual(['Other_debug', APP_ID]);
  expect(apps[1]!.URL).toBe(url);
});

it('finds an earlier install by address even under another Id, and honours "don\'t ask again"', () => {
  const fs = files({ 'launcher/Appinfo.json|1': JSON.stringify({ AppInfo: [{ ...other, Id: 'Manual_debug', URL: `${location.origin}/` }] }) });
  tv.Hisense = { File: { read: (path: string, mode: number) => fs.read(path, mode), write: vi.fn() } };
  expect(installSupport()).toBe('installed');
  fs.store.clear();
  expect(shouldOfferInstall()).toBe(true);
  dismissPrompt();
  expect(shouldOfferInstall()).toBe(false);
});
