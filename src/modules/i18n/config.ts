/**
 * i18n Configuration
 *
 * Configures i18next for internationalization support.
 * Features:
 * - Lazy-loading of translation namespaces
 * - Language detection from localStorage
 * - Fallback to English for missing translations
 * - Development mode warnings for missing keys
 */

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { BackendModule } from 'i18next';

// Import supported languages configuration
import { languages } from '@/modules/i18n/languages';
import {
  readUserPreference,
  subscribeToUserPreferences,
  syncSavedUserPreference,
  writeUserPreference,
} from '@/shared/userSettings';

// Translation files are separate JSON modules. Resolve them by requested
// language/namespace so unused languages and settings namespaces stay off the
// initial download.
const localeLoaders = import.meta.glob<{ default: Record<string, unknown> }>('./locales/*/*.json');
const localeBackend: BackendModule = {
  type: 'backend',
  init: () => undefined,
  read(language, namespace, callback) {
    const loadLocale = localeLoaders[`./locales/${language}/${namespace}.json`];
    if (!loadLocale) {
      callback(null, {});
      return;
    }

    void loadLocale()
      .then((module) => callback(null, module.default))
      .catch((error: unknown) => callback(error instanceof Error ? error : String(error), null));
  },
};

// The chosen language lives in auth.db so it follows the user between devices.
// It is read synchronously from the preference mirror because i18n has to be
// configured at module load, long before any request could resolve.
const getSavedLanguage = (): string => {
  const saved = readUserPreference<string | null>('userLanguage', null);
  // Validate that the saved language is supported
  if (saved && languages.some(lang => lang.value === saved)) {
    return saved;
  }
  return import.meta.env.VITE_DEFAULT_LANGUAGE || 'zh-CN';
};

function updateDocumentLanguage(language: string) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language;
  }
}

const initialLanguage = getSavedLanguage();
updateDocumentLanguage(initialLanguage);

// Initialize i18next
i18n
  .use(localeBackend)
  .use(initReactI18next) // Pass i18n instance to react-i18next
  .init({
    // Default language
    lng: initialLanguage,

    // Fallback language when a translation is missing
    fallbackLng: 'en',

    // Enable debug mode in development (logs missing keys to console)
    debug: false,

    // Namespaces load on demand through localeBackend.
    ns: ['common'],
    defaultNS: 'common',

    // Key separator for nested keys (default: '.')
    keySeparator: '.',

    // Namespace separator (default: ':')
    nsSeparator: ':',

    // Save missing translations (disabled - requires manual review)
    saveMissing: false,

    // Interpolation settings
    interpolation: {
      escapeValue: false, // React already escapes values
    },

    // React-specific settings
    react: {
      useSuspense: true, // Use Suspense for lazy-loading
      bindI18n: 'languageChanged', // Re-render on language change
      bindI18nStore: false, // Don't re-render on resource changes
    },
  });

// Save language preference when it changes
i18n.on('languageChanged', (lng: string) => {
  updateDocumentLanguage(lng);
  writeUserPreference('userLanguage', lng);
});

// A language chosen on another device arrives with the hydrated preferences,
// after i18n was already initialized with whatever the mirror held.
subscribeToUserPreferences(() => {
  const saved = readUserPreference<string | null>('userLanguage', null);
  if (saved && saved !== i18n.language && languages.some(lang => lang.value === saved)) {
    void i18n.changeLanguage(saved);
  }
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    // Linger sends this after the shared account preference has been saved.
    if (event.key === 'user-language-saved' && event.newValue) syncSavedUserPreference('userLanguage');
  });
}

export default i18n;
