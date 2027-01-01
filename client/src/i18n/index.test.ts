import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CONFIGURED_LANGUAGE_ORDER } from './languages';

// The i18n module is a singleton that initialises on import, so these tests
// share one instance and run in file order: the "not loaded yet" assertions
// must stay before the on-demand ones.
//
// The detector inputs are stubbed BEFORE the module under test is imported
// (dynamic import in beforeAll): no stored choice (node has no localStorage)
// and a French browser, so the boot language is deterministically « fr » with
// English as fallback. Node also has no window/localStorage, so the boot
// region resolves to the logged-out one (login) — see routeNamespaces.ts.
vi.stubGlobal('navigator', { language: 'fr-FR', languages: ['fr-FR'] });

let i18n: typeof import('./index').default;
let i18nReady: Promise<void>;
let ensureNamespaces: typeof import('./index').ensureNamespaces;
let SUPPORTED_LANGUAGES: string[];
let BOOT_NAMESPACES: readonly string[];

beforeAll(async () => {
    const mod = await import('./index');
    const regions = await import('./routeNamespaces');
    i18n = mod.default;
    i18nReady = mod.i18nReady;
    ensureNamespaces = mod.ensureNamespaces;
    SUPPORTED_LANGUAGES = mod.SUPPORTED_LANGUAGES;
    BOOT_NAMESPACES = regions.BOOT_NAMESPACES;
    await i18nReady;
});

describe('i18n lazy locale loading', () => {
    it('discovers SUPPORTED_LANGUAGES from the locale folders, configured languages first', () => {
        expect(SUPPORTED_LANGUAGES).toContain('en');
        expect(SUPPORTED_LANGUAGES).toContain('fr');
        expect(new Set(SUPPORTED_LANGUAGES).size).toBe(SUPPORTED_LANGUAGES.length);
        const configuredPresent = CONFIGURED_LANGUAGE_ORDER.filter((l) =>
            SUPPORTED_LANGUAGES.includes(l)
        );
        expect(SUPPORTED_LANGUAGES.slice(0, configuredPresent.length)).toEqual(configuredPresent);
    });

    it('loads only the boot namespaces at boot (core + initial region), with the English fallback', () => {
        expect(i18n.isInitialized).toBe(true);
        expect(i18n.resolvedLanguage).toBe('fr');
        expect(BOOT_NAMESPACES).toContain('common');
        for (const ns of BOOT_NAMESPACES) {
            expect(i18n.hasResourceBundle('fr', ns), `fr/${ns}`).toBe(true);
            expect(i18n.hasResourceBundle('en', ns), `en/${ns}`).toBe(true);
        }
    });

    it('does NOT load namespaces outside the boot set', () => {
        expect(BOOT_NAMESPACES).not.toContain('budget');
        expect(BOOT_NAMESPACES).not.toContain('recipes');
        expect(i18n.hasResourceBundle('fr', 'budget')).toBe(false);
        expect(i18n.hasResourceBundle('en', 'budget')).toBe(false);
        expect(i18n.hasResourceBundle('fr', 'recipes')).toBe(false);
    });

    it('serves real translations for boot namespaces, including cross-namespace keys', () => {
        expect(i18n.t('states.loading')).toBe('Chargement…');
        expect(i18n.t('nav:items.today')).toBe("Aujourd'hui");
        expect(i18n.t('auth:tagline')).toBe('Le numérique au service du lien familial');
    });

    it('loads further namespaces on demand, English fallback included', async () => {
        await i18n.loadNamespaces(['budget']);
        expect(i18n.hasResourceBundle('fr', 'budget')).toBe(true);
        expect(i18n.hasResourceBundle('en', 'budget')).toBe(true);
        expect(i18n.t('budget:loading')).toBe('Chargement du budget…');
    });

    it('ensureNamespaces requests namespaces fire-and-forget', async () => {
        ensureNamespaces(['kakeibo']);
        // Both languages load in parallel — wait for the pair, not just fr.
        await vi.waitFor(() => {
            expect(i18n.hasResourceBundle('fr', 'kakeibo')).toBe(true);
            expect(i18n.hasResourceBundle('en', 'kakeibo')).toBe(true);
        });
        expect(i18n.t('kakeibo:mode.classic')).toBe('Classique');
    });

    it('loads a new language on demand on changeLanguage, fallback included', async () => {
        await i18n.changeLanguage('de');
        expect(i18n.resolvedLanguage).toBe('de');
        // Everything requested so far (boot set + on-demand namespaces) is
        // available in the new language, so no region re-suspends.
        for (const ns of [...BOOT_NAMESPACES, 'budget', 'kakeibo']) {
            expect(i18n.hasResourceBundle('de', ns), `de/${ns}`).toBe(true);
            expect(i18n.hasResourceBundle('en', ns), `en/${ns}`).toBe(true);
        }
        expect(i18n.t('states.loading')).toBe('Wird geladen…');
        expect(i18n.t('budget:loading')).toBe('Budget wird geladen…');
    });

    it('reports an error without data for an unknown language or namespace', async () => {
        const backend = i18n.services.backendConnector.backend as {
            read: (lng: string, ns: string, cb: (err: unknown, data?: unknown) => void) => void;
        };
        const readOnce = (lng: string, ns: string) =>
            new Promise<{ err: unknown; data: unknown }>((resolve) => {
                backend.read(lng, ns, (err, data) => resolve({ err, data }));
            });

        const unknownLanguage = await readOnce('xx', 'common');
        expect(unknownLanguage.err).toBeTruthy();
        expect(unknownLanguage.data).toBeFalsy();

        const unknownNamespace = await readOnce('en', 'nope');
        expect(unknownNamespace.err).toBeTruthy();
        expect(unknownNamespace.data).toBeFalsy();
    });
});
