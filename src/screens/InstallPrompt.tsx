import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { api } from '../api/client';
import { InstallLog, scrollInstallLog } from '../components/InstallLog';
import { useTranslate } from '../i18n/I18nContext';
import type { TranslationKey } from '../i18n';
import { Focusable, useFocusManager } from '../navigation/FocusContext';
import { listenToRemote } from '../platform/remote';
import { APP_NAME, ICON_PATH, dismissPrompt, installApp, installReport, promptDismissed } from '../platform/vidaaInstall';

type Step = 'ask' | 'working' | 'installed' | 'failed';
interface Choice { key: string; label: TranslationKey; primary?: boolean; choose: () => void }

/**
 * The start-up check, run only on TV browsers with an install bridge. Its report always goes to the server
 * (`/api/install-log`), so a TV that never shows the offer can still be diagnosed from a computer.
 */
export function shouldOfferInstall() {
  const report = installReport();
  void api.installLog('check', report.support !== 'unsupported', report.log);
  return report.support === 'available' && !promptDismissed();
}

/**
 * First-use check on a VIDAA TV whose browser can add apps to the launcher: offers to install before the app
 * starts. `done` continues into the app in this browser tab, whatever was chosen. After an attempt the screen
 * shows the step-by-step log of what the TV answered.
 */
export function InstallPrompt({ done }: { done: () => void }) {
  const t = useTranslate(); const focus = useFocusManager();
  const [step, setStep] = useState<Step>('ask');
  const [log, setLog] = useState<string[]>();
  const busy = useRef(false); const scroller = useRef<HTMLPreElement>(null);
  const install = () => {
    if (busy.current) return;
    busy.current = true; setStep('working');
    // Let the "Installing…" state paint first: the native bridges are synchronous and can take a moment.
    window.setTimeout(() => {
      let result: ReturnType<typeof installApp>;
      try { result = installApp(); } catch (error) { result = { ok: false, attempts: [], log: [`unexpected error: ${String(error)}`] }; }
      busy.current = false; setLog(result.log); setStep(result.ok ? 'installed' : 'failed');
      void api.installLog('install', result.ok, result.log);
    }, 50);
  };
  const choices: Choice[] = step === 'ask' ? [
    { key: 'install', label: 'install.action', primary: true, choose: install },
    { key: 'later', label: 'install.later', choose: done },
    { key: 'never', label: 'install.never', choose: () => { dismissPrompt(); done(); } }
  ] : step === 'installed' ? [
    { key: 'continue', label: 'install.continue', primary: true, choose: done }
  ] : step === 'failed' ? [
    { key: 'retry', label: 'install.retry', primary: true, choose: install },
    { key: 'later', label: 'install.continueBrowser', choose: done },
    { key: 'never', label: 'install.never', choose: () => { dismissPrompt(); done(); } }
  ] : [];
  const keys = choices.map(choice => `install:${choice.key}`).join(',');
  useLayoutEffect(() => { if (choices[0]) focus.focus(`install:${choices[0].key}`); }, [keys]);
  const latest = useRef({ step, done }); latest.current = { step, done };
  useEffect(() => listenToRemote(action => {
    if (latest.current.step === 'working') return;
    if (action === 'BACK') latest.current.done();
    else if (action === 'SELECT') focus.select();
    else if (scrollInstallLog(scroller.current, action)) return;
    else if (action === 'NAV_LEFT' || action === 'NAV_UP') focus.move('left');
    else if (action === 'NAV_RIGHT' || action === 'NAV_DOWN') focus.move('right');
  }), []);
  const message: Record<Step, TranslationKey> = { ask: 'install.help', working: 'install.working', installed: 'install.installed', failed: 'install.failed' };
  return <main className={`screen install-screen${log ? ' with-log' : ''}`}>
    <div className="install-card" role="dialog" aria-modal="true" aria-labelledby="install-title" aria-describedby="install-message">
      <img className="install-icon" src={ICON_PATH} alt="" width={160} height={160} />
      <div className="install-copy">
        <span className="eyebrow">{t('install.eyebrow')}</span>
        <h1 id="install-title">{t(step === 'installed' ? 'install.installedTitle' : 'install.title', { name: APP_NAME })}</h1>
        <p id="install-message" role="status" aria-live="polite" className={step === 'failed' ? 'error' : ''}>{t(message[step], { name: APP_NAME })}</p>
        {step === 'ask' && <p className="install-note">{t('install.note')}</p>}
        {step === 'working' ? <div className="install-progress"><span className="spinner" /></div>
          : <div className="install-actions">{choices.map((choice, index) => <Focusable key={choice.key} focusKey={`install:${choice.key}`} group="install" index={index} orientation="horizontal" className={choice.primary ? 'primary-button' : 'secondary-button'} onSelect={choice.choose}>{t(choice.label)}</Focusable>)}</div>}
        {log && <><p className="install-note">{t('install.logHelp', { url: `${location.origin}/api/install-log` })}</p><InstallLog lines={log} scroller={scroller} /></>}
      </div>
    </div>
  </main>;
}
