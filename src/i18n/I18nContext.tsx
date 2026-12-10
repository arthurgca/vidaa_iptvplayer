import { createContext } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { languageLoaded, loadLanguage, localeTag, setActiveLocale, translate, type Language, type TranslateVars, type TranslationKey } from './index';

export interface I18n {
  language: Language;
  locale: string;
  t: (key: TranslationKey, vars?: TranslateVars) => string;
}

const build = (language: Language): I18n => ({ language, locale: localeTag(language), t: (key, vars) => translate(language, key, vars) });

const I18nContext = createContext<I18n>(build('en'));

export function I18nProvider({ language: requested, children }: { language: Language; children: preact.ComponentChildren }) {
  // Keep showing the last loaded language while a newly chosen dictionary chunk arrives.
  const shown = useRef(requested); const [, loaded] = useState(0);
  if (languageLoaded(requested)) shown.current = requested;
  useEffect(() => {
    if (languageLoaded(requested)) return;
    let current = true;
    void loadLanguage(requested).then(() => { if (current) loaded(value => value + 1); }).catch(() => undefined);
    return () => { current = false; };
  }, [requested]);
  const language = shown.current;
  // Set during render so helpers called outside the tree (formatTime) format in the language on screen.
  setActiveLocale(language);
  const value = useMemo(() => build(language), [language]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() { return useContext(I18nContext); }
export function useTranslate() { return useI18n().t; }
