import { loadLanguage } from '../src/i18n';

// jsdom has no media pipeline: give <video> inert pause/load so teardown paths run quietly.
if (typeof HTMLMediaElement !== 'undefined') {
  for (const name of ['pause', 'load'] as const) Object.defineProperty(HTMLMediaElement.prototype, name, { configurable: true, writable: true, value() { /* no media pipeline in jsdom */ } });
}

// Production loads one dictionary chunk on demand; tests render synchronously with both available.
await Promise.all([loadLanguage('en'), loadLanguage('pt')]);
