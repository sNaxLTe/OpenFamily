import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

// The Settings module graph pulls lib/api (localStorage at import time in a
// node environment): mock the leaf module so the real page module loads.
vi.mock('../lib/api', () => ({
    api: {
        get: vi.fn(async () => ({ success: false })),
        post: vi.fn(async () => ({ success: false })),
        put: vi.fn(async () => ({ success: false })),
        delete: vi.fn(async () => ({ success: false })),
        getBlob: vi.fn(async () => new Blob()),
        setToken: vi.fn(),
        getToken: vi.fn(() => null),
    },
    ApiError: class ApiError extends Error {
        readonly status: number;
        constructor(message: string, status: number) {
            super(message);
            this.status = status;
        }
    },
}));

import { MODULE_DEFINITIONS } from './Settings';

const LOCALES = ['ca', 'de', 'en', 'es', 'fr', 'pt', 'ru', 'zh'] as const;

const readLocale = (locale: string, namespace: string): Record<string, unknown> =>
    JSON.parse(readFileSync(new URL(`../i18n/locales/${locale}/${namespace}.json`, import.meta.url), 'utf8'));

/** Resolves a "namespace:path.to.key" translation key against a locale file. */
const resolveKey = (locale: string, key: string): unknown => {
    const separator = key.indexOf(':');
    const namespace = separator === -1 ? 'common' : key.slice(0, separator);
    const path = separator === -1 ? key : key.slice(separator + 1);
    let node: unknown = readLocale(locale, namespace);
    for (const part of path.split('.')) {
        if (node === null || typeof node !== 'object') return undefined;
        node = (node as Record<string, unknown>)[part];
    }
    return node;
};

describe('MODULE_DEFINITIONS', () => {
    it('includes the lists module, supported by the server TOGGLEABLE_MODULES', () => {
        expect(MODULE_DEFINITIONS).toContainEqual({
            key: 'lists',
            labelKey: 'nav:items.lists',
            descKey: 'settings:modules.descriptions.lists',
        });
    });

    it('keeps every module key unique', () => {
        const keys = MODULE_DEFINITIONS.map((mod) => mod.key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it.each(LOCALES)('resolves every labelKey and descKey in the %s locale', (locale) => {
        for (const mod of MODULE_DEFINITIONS) {
            const label = resolveKey(locale, mod.labelKey);
            const description = resolveKey(locale, mod.descKey);
            expect(typeof label, `${locale} ${mod.labelKey}`).toBe('string');
            expect((label as string).length, `${locale} ${mod.labelKey}`).toBeGreaterThan(0);
            expect(typeof description, `${locale} ${mod.descKey}`).toBe('string');
            expect((description as string).length, `${locale} ${mod.descKey}`).toBeGreaterThan(0);
        }
    });
});
