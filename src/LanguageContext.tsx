import { createContext, Fragment, useContext, type ReactNode } from 'react';
import {
  LOCALE_BY_LANG,
  SPEECH_LANG_BY_LANG,
  t as translate,
  type AppLanguage,
  type TranslationKey,
  type TVars,
} from './i18n';

const LanguageContext = createContext<AppLanguage>('en');

export function LanguageProvider({
  value,
  children,
}: {
  value: AppLanguage;
  children: ReactNode;
}) {
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): AppLanguage {
  return useContext(LanguageContext);
}

/** Locale for date/time formatting. */
export function useLocale(): string {
  return LOCALE_BY_LANG[useLanguage()];
}

/** Sesli komut (Web Speech API) dil etiketi. */
export function useSpeechLang(): string {
  return SPEECH_LANG_BY_LANG[useLanguage()];
}

/** Plain text translation function. `{name}` placeholders are filled in. */
export function useT(): (key: TranslationKey, vars?: TVars) => string {
  const lang = useLanguage();
  return (key, vars) => translate(lang, key, vars);
}

/**
 * Formatted (JSX-containing) translation. Values may be strings or React nodes;
 * `{name}` placeholders are replaced with the corresponding node.
 */
export function useRichT(): (key: TranslationKey, vars?: Record<string, ReactNode>) => ReactNode {
  const lang = useLanguage();
  return (key, vars) => {
    const template = translate(lang, key);
    if (!vars) return template;
    return template.split(/(\{\w+\})/g).map((part, i) => {
      const match = /^\{(\w+)\}$/.exec(part);
      if (match && match[1] in vars) {
        return <Fragment key={i}>{vars[match[1]]}</Fragment>;
      }
      return <Fragment key={i}>{part}</Fragment>;
    });
  };
}
