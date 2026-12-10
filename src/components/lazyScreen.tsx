import { h, type ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { useTranslate } from '../i18n/I18nContext';
import { ErrorState, Spinner } from './common';

/**
 * A route component kept out of the startup bundle. `preload()` fetches its chunk ahead of time
 * (the app does so once it is idle), so the remote never waits on it in normal use.
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>) {
  let component: ComponentType<P> | undefined;
  let pending: Promise<void> | undefined;
  const preload = () => pending ??= load().then(value => { component = value; }, error => { pending = undefined; throw error; });
  function LazyScreen(props: P) {
    const t = useTranslate();
    const [failed, setFailed] = useState(false); const [, setReady] = useState(false);
    useEffect(() => {
      if (component) return;
      let alive = true;
      preload().then(() => { if (alive) setReady(true); }, () => { if (alive) setFailed(true); });
      return () => { alive = false; };
    }, [failed]);
    if (component) return h(component, props);
    return failed ? <ErrorState error={t('browse.unavailable')} retry={() => setFailed(false)} /> : <Spinner />;
  }
  return Object.assign(LazyScreen, { preload });
}
