import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const LOCALES = ['ca', 'de', 'en', 'es', 'fr', 'pt', 'ru', 'zh'] as const;

const readLocale = (locale: string, namespace: string): Record<string, unknown> =>
    JSON.parse(readFileSync(new URL(`./locales/${locale}/${namespace}.json`, import.meta.url), 'utf8'));

// Keys added for the shell/accessibility/offline lot: the offline banner in
// Layout (common.json) and the lists module description in Settings
// (settings.json). check:i18n enforces structural parity; these tests pin the
// exact keys the components rely on.
describe('offline banner keys (common.json)', () => {
    it.each(LOCALES)('%s has non-empty offline banner strings', (locale) => {
        const common = readLocale(locale, 'common') as {
            offline?: { banner?: unknown; cachedAt?: unknown; readOnly?: unknown };
        };
        expect(typeof common.offline?.banner, `${locale} offline.banner`).toBe('string');
        expect((common.offline?.banner as string).length).toBeGreaterThan(0);
        expect(typeof common.offline?.readOnly, `${locale} offline.readOnly`).toBe('string');
        expect((common.offline?.readOnly as string).length).toBeGreaterThan(0);
    });

    it.each(LOCALES)('%s interpolates the cachedAt date with the {{date}} placeholder', (locale) => {
        const common = readLocale(locale, 'common') as { offline?: { cachedAt?: unknown } };
        expect(common.offline?.cachedAt).toContain('{{date}}');
    });

    it.each(LOCALES)('%s has the category name label for the Settings category rows', (locale) => {
        const common = readLocale(locale, 'common') as { labels?: { categoryName?: unknown } };
        expect(typeof common.labels?.categoryName, `${locale} labels.categoryName`).toBe('string');
        expect((common.labels?.categoryName as string).length).toBeGreaterThan(0);
    });
});

describe('lists module description (settings.json)', () => {
    it.each(LOCALES)('%s has settings.modules.descriptions.lists', (locale) => {
        const settings = readLocale(locale, 'settings') as {
            modules?: { descriptions?: { lists?: unknown } };
        };
        expect(typeof settings.modules?.descriptions?.lists, `${locale} modules.descriptions.lists`).toBe('string');
        expect((settings.modules?.descriptions?.lists as string).length).toBeGreaterThan(0);
    });
});
