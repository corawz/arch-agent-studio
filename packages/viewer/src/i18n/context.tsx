import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import {
  MESSAGES,
  detectInitialLocale,
  readStoredLocale,
  saveStoredLocale,
  type Locale,
  type Messages,
} from "./messages.js";

export interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: Messages;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "en",
  setLocale: () => {},
  t: MESSAGES.en,
});

function resolveInitialLocale(): Locale {
  if (typeof window === "undefined") return "en";
  return detectInitialLocale({
    search: window.location.search,
    hash: window.location.hash,
    stored: readStoredLocale(),
    navigatorLanguages: typeof navigator !== "undefined" ? navigator.languages : undefined,
    navigatorLanguage: typeof navigator !== "undefined" ? navigator.language : undefined,
  });
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(resolveInitialLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    // Persist only on explicit manual click so auto-detection never touches storage.
    saveStoredLocale(next);
  }, []);

  const t = MESSAGES[locale];

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
      document.title = t.appTitle;
    }
  }, [locale, t.appTitle]);

  return (
    <I18nContext.Provider value={{ locale, setLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
