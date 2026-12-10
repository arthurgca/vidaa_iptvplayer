import type { Ref } from 'preact';
import type { RemoteAction } from '../platform/remote';

/** The install report as the TV shows it: monospace, scrolled with the remote (it holds no focus targets). */
export function InstallLog({ lines, scroller }: { lines: string[]; scroller: Ref<HTMLPreElement> }) {
  return <pre className="install-log" ref={scroller} aria-label="log">{lines.join('\n')}</pre>;
}

/** Scrolls the log for Up/Down and CH+/CH-; true when the key was used. */
export function scrollInstallLog(element: HTMLElement | null, action: RemoteAction) {
  if (!element) return false;
  const step = action === 'NAV_UP' || action === 'NAV_DOWN' ? element.clientHeight / 4 : element.clientHeight * .9;
  if (action === 'NAV_UP' || action === 'CHANNEL_UP') element.scrollTop -= step;
  else if (action === 'NAV_DOWN' || action === 'CHANNEL_DOWN') element.scrollTop += step;
  else return false;
  return true;
}
