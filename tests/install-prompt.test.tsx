// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { api } from '../src/api/client';
import { APP_ID } from '../src/platform/vidaaInstall';
import { Settings } from '../src/screens/Settings';
import { FocusProvider, useFocusManager } from '../src/navigation/FocusContext';
import { I18nProvider } from '../src/i18n/I18nContext';
import type { FocusManager } from '../src/navigation/FocusManager';
import { listenToRemote, type RemoteAction } from '../src/platform/remote';

const tv = window as unknown as Record<string, unknown>;
let root: HTMLDivElement;
let stored: string | undefined;
let accept = true;
const settle = (ms = 0) => act(() => new Promise<void>(resolve => setTimeout(resolve, ms)));
const press = async (key: string) => { act(() => { (document.activeElement ?? document).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }); await settle(); };
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.focusKey;

beforeEach(() => {
  vi.spyOn(api, 'installLog').mockResolvedValue(undefined);
  localStorage.clear(); history.replaceState(null, '', '/'); stored = undefined; accept = true;
  // A legacy VIDAA TV: one launcher list behind Hisense.File.
  tv.Hisense = { File: { read: () => stored ?? '', write: (_path: string, data: string) => { if (!accept) throw new Error('denied'); stored = data; } } };
  vi.spyOn(api, 'status').mockResolvedValue({ version: '1.2.2', configured: false, language: 'en', languageConfigured: true, autoplayLive: false });
  vi.spyOn(api, 'config').mockResolvedValue({ xtreamBaseUrl: '', xtreamUsername: '', xtreamPassword: '', xmltvUrl: '', epgRefreshHours: 6, preferredLiveFormat: 'auto', autoplayLive: false, rememberLastChannel: true, language: 'en', passwordConfigured: false, languageConfigured: true, configured: false });
  root = document.createElement('div'); document.body.append(root);
});
afterEach(() => { act(() => render(null, root)); root.remove(); delete tv.Hisense; vi.restoreAllMocks(); });
/** Mounts the app and waits out the on-demand installer chunk (shown as a spinner while it loads). */
async function mount() {
  act(() => render(<App />, root)); await settle();
  for (let i = 0; i < 100 && root.querySelector('.state-panel .spinner') && !root.querySelector('.install-screen'); i++) await settle(5);
}

it('offers installation before the app starts, installs, then continues into the app', async () => {
  const post = vi.spyOn(api, 'installLog').mockResolvedValue(undefined);
  await mount();
  expect(post).toHaveBeenCalledWith('check', true, expect.arrayContaining(['result: not installed']));
  expect(root.querySelector('.install-screen h1')?.textContent).toBe('Install VIDAA IPTV on this TV?');
  expect(api.status).not.toHaveBeenCalled();
  expect(focused()).toBe('install:install');
  await press('ArrowRight'); expect(focused()).toBe('install:later');
  await press('ArrowLeft'); await press('Enter');
  expect(root.querySelector('.install-progress')).not.toBeNull();
  await settle(60);
  expect(JSON.parse(stored!).AppInfo.map((entry: { Id: string }) => entry.Id)).toEqual([APP_ID]);
  expect(root.querySelector('.install-screen h1')?.textContent).toBe('VIDAA IPTV is installed');
  expect(root.querySelector('.install-screen .install-log')?.textContent).toContain(`read back: entry opens ${location.origin}/?source=vidaa-app (as written)`);
  expect(focused()).toBe('install:continue');
  await press('Enter'); await settle();
  expect(root.querySelector('.install-screen')).toBeNull();
  expect(api.status).toHaveBeenCalled();
});

it('reports a refused install and lets the user continue in the browser', async () => {
  accept = false;
  await mount(); await press('Enter'); await settle(60);
  expect(root.querySelector('#install-message')?.className).toBe('error');
  expect(root.querySelector('.install-log')?.textContent).toContain('write: throws Error: denied');
  expect(focused()).toBe('install:retry');
  await press('ArrowRight'); await press('Enter'); await settle();
  expect(root.querySelector('.install-screen')).toBeNull();
  // "Not now" style exits ask again on the next start.
  act(() => render(null, root)); await mount();
  expect(root.querySelector('.install-screen')).not.toBeNull();
});

it('Back skips once; "Don\'t ask again" is remembered', async () => {
  await mount(); await press('Escape');
  expect(root.querySelector('.install-screen')).toBeNull();
  act(() => render(null, root)); await mount();
  await press('ArrowRight'); await press('ArrowRight'); expect(focused()).toBe('install:never');
  await press('Enter');
  act(() => render(null, root)); await mount();
  expect(root.querySelector('.install-screen')).toBeNull();
});

it('does not ask when started from the launcher or already installed', async () => {
  history.replaceState(null, '', '/?source=vidaa-app');
  await mount(); expect(root.querySelector('.install-screen')).toBeNull();
  act(() => render(null, root)); history.replaceState(null, '', '/');
  stored = JSON.stringify({ AppInfo: [{ Id: APP_ID, URL: `${location.origin}/?source=vidaa-app` }] });
  await mount(); expect(root.querySelector('.install-screen')).toBeNull();
});

it('Settings → General installs later, shows the step log, then offers to install again', async () => {
  let focus!: FocusManager, handler: ((action: RemoteAction) => boolean) | null = null;
  function Harness() { focus = useFocusManager(); return <Settings language="en" setLanguage={() => undefined} saved={() => undefined} cleared={() => undefined} registerAction={value => { handler = value; }} />; }
  const stop = listenToRemote(action => handler?.(action));
  const post = vi.spyOn(api, 'installLog').mockResolvedValue(undefined);
  act(() => render(<I18nProvider language="en"><FocusProvider><Harness /></FocusProvider></I18nProvider>, root)); await settle();
  expect(root.textContent).toContain('TV app');
  act(() => { focus.focus('settings:install'); focus.select(); }); await settle();
  expect(JSON.parse(stored!).AppInfo[0].Id).toBe(APP_ID);
  const log = root.querySelector('.install-log-dialog .install-log')?.textContent ?? '';
  expect(log).toContain('Hisense.File launcher/Appinfo.json mode 1:');
  expect(log).toContain('result: installed through Hisense.File launcher/Appinfo.json mode 1');
  expect(post).toHaveBeenCalledWith('install', true, expect.arrayContaining(['result: installed through Hisense.File launcher/Appinfo.json mode 1']));
  await press('Enter');
  expect(root.querySelector('.install-log-dialog')).toBeNull();
  expect(root.querySelector('[data-focus-key="settings:install"]')?.textContent).toBe('Install again');
  expect(root.textContent).toContain('Installed in the TV\'s app list.');
  expect(root.querySelector('.settings-save-bar p')?.textContent).toContain('Installed. Open it from the TV\'s Apps menu');
  stop();
});

it('Settings explains ordinary browsers and still offers diagnostics', async () => {
  delete tv.Hisense;
  let focus!: FocusManager;
  function Harness() { focus = useFocusManager(); return <Settings language="en" setLanguage={() => undefined} saved={() => undefined} cleared={() => undefined} />; }
  vi.spyOn(api, 'installLog').mockResolvedValue(undefined);
  act(() => render(<I18nProvider language="en"><FocusProvider><Harness /></FocusProvider></I18nProvider>, root)); await settle();
  expect(root.textContent).toContain('This browser cannot add apps');
  expect(root.querySelector('[data-focus-key="settings:install"]')).toBeNull();
  act(() => { focus.focus('settings:install-log'); focus.select(); }); await settle();
  expect(root.querySelector('.install-log')?.textContent).toContain('result: no install bridge in this browser');
});
