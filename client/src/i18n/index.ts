import i18n from 'i18next';
import type { BackendModule, ReadCallback } from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { CONFIGURED_LANGUAGE_ORDER } from './languages';
import { BOOT_NAMESPACES } from './routeNamespaces';

// Lazy locale loading: each ./locales/<lng>/<namespace>.json becomes its own
// async chunk instead of inflating the initial bundle. Dropping a new JSON
// file in that folder is still enough — no manual wiring needed.
const localeLoaders = import.meta.glob('./locales/*/*.json');

type NamespaceBundle = Record<string, unknown>;
type LocaleLoader = () => Promise<unknown>;

// Languages and loaders are discovered from the glob paths themselves, so a
// new locale folder or namespace file needs no code change.
const LOCALE_PATH = /^\.\/locales\/([^/]+)\/([^/]+)\.json$/;
const loadersByLanguage = new Map<string, Map<string, LocaleLoader>>();

for (const filePath of Object.keys(localeLoaders)) {
    const match = filePath.match(LOCALE_PATH);
    if (!match) continue;
    const [, lng, ns] = match;
    let byNamespace = loadersByLanguage.get(lng);
    if (!byNamespace) {
        byNamespace = new Map();
        loadersByLanguage.set(lng, byNamespace);
    }
    byNamespace.set(ns, localeLoaders[filePath] as LocaleLoader);
}

// Languages are discovered from the locale folders themselves: to add a new
// language, just drop a `locales/<lng>/` folder of JSON files — it appears in
// the switcher automatically. Configured languages are listed first in config
// order, followed by unconfigured locale folders A→Z.
const discovered = Array.from(loadersByLanguage.keys());
export const SUPPORTED_LANGUAGES: string[] = [
    ...CONFIGURED_LANGUAGE_ORDER.filter((l) => discovered.includes(l)),
    ...discovered.filter((l) => !CONFIGURED_LANGUAGE_ORDER.includes(l)).sort(),
];

// i18next backend resolving a locale JSON through its dynamic import. i18next
// calls read() for every language/namespace missing from its store: at boot
// for the detected language plus the English fallback (the boot set only — see
// routeNamespaces.ts), then on demand as regions declare their namespaces.
// A failed read is reported WITHOUT a payload so the connector does not retry
// endlessly: the namespace is marked as settled, react-i18next keeps rendering
// and the missing keys fall back to English, exactly like an untranslated
// string today.
const lazyLocaleBackend: BackendModule = {
    type: 'backend',
    init: () => {},
    read: (language: string, namespace: string, callback: ReadCallback) => {
        const loader = loadersByLanguage.get(language)?.get(namespace);
        if (!loader) {
            callback(new Error(`[i18n] no locale file for ${language}/${namespace}`), undefined);
            return;
        }
        loader().then(
            (mod) => callback(null, (mod as { default: NamespaceBundle }).default),
            (error: unknown) =>
                callback(error instanceof Error ? error : new Error(String(error)), undefined)
        );
    },
};

// index.html ships a hard-coded <html lang>, which would stay wrong for every
// other language — screen readers announce the page in it and search engines
// use it. Keep it in sync with the language actually rendered.
const syncDocumentLang = () => {
    const lng = (i18n.resolvedLanguage || i18n.language || 'en').split('-')[0];
    if (typeof document !== 'undefined') document.documentElement.lang = lng;
};
i18n.on('languageChanged', syncDocumentLang);

// Resolves once the boot namespaces (core + initial region, for the detected
// language and the English fallback) have loaded — or failed, in which case
// English still renders. main.tsx holds the first render until then so the
// shell never reads translations before they are ready; every other namespace
// loads on demand behind the Suspense boundaries in App.tsx. Never rejects.
export const i18nReady: Promise<void> = new Promise((resolve) => {
    void i18n
        .use(LanguageDetector)
        .use(lazyLocaleBackend)
        .use(initReactI18next)
        .init(
            {
                // Only the boot set is loaded up front; the rest is requested
                // on demand via loadNamespaces (see ensureNamespaces below and
                // the NamespaceBoundary component in App.tsx). A fresh array:
                // i18next appends on-demand namespaces to options.ns.
                ns: [...BOOT_NAMESPACES],
                // No bundled `resources`: every locale goes through the lazy
                // backend above.
                supportedLngs: SUPPORTED_LANGUAGES.length ? SUPPORTED_LANGUAGES : ['en'],
                // English is the default for any browser that is not French.
                fallbackLng: 'en',
                load: 'languageOnly',
                nonExplicitSupportedLngs: true,
                defaultNS: 'common',
                detection: {
                    order: ['localStorage', 'navigator'],
                    lookupLocalStorage: 'i18nextLng',
                    caches: ['localStorage'],
                },
                interpolation: { escapeValue: false },
                returnNull: false,
                // A string left empty by a translation in progress is shown in English,
                // like one that is missing.
                returnEmptyString: false,
                saveMissing: import.meta.env.DEV,
                missingKeyHandler: (_lngs: readonly string[], ns: string, key: string) => {
                    if (import.meta.env.DEV) {
                        console.warn(`[i18n] missing key: ${ns}:${key}`);
                    }
                },
            },
            () => {
                syncDocumentLang();
                resolve();
            }
        );
});

/**
 * Request namespaces on demand, fire-and-forget. i18next loads them for the
 * current language plus the English fallback and appends them to its known
 * namespace list (so a later language change reloads them too). Used to top up
 * the boot set once the server config / session are known; the Suspense
 * boundaries in App.tsx request anything still missing when a region renders.
 */
export function ensureNamespaces(namespaces: readonly string[]): void {
    if (namespaces.length === 0) return;
    void i18n.loadNamespaces([...namespaces]);
}

export default i18n;
