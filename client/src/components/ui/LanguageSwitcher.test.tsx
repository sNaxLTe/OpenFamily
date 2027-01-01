import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// react-i18next keeps its real exports (i18n/index.ts needs initReactI18next);
// only useTranslation is stubbed so assertions see translation KEYS.
vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'fr', resolvedLanguage: 'fr' },
        }),
    };
});

// Avoid the api/localStorage chain of the real modules; the click handler is
// not exercised by these server-rendered tests.
vi.mock('../../lib/language', () => ({ changeAppLanguage: vi.fn(async () => true) }));
vi.mock('./Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

import { LanguageSwitcher } from './LanguageSwitcher';
import { SUPPORTED_LANGUAGES } from '../../i18n';

describe('LanguageSwitcher targets', () => {
    it('gives every language button a 44px minimum target (was ~24px tall)', () => {
        const html = renderToStaticMarkup(<LanguageSwitcher />);
        const buttons = html.match(/<button[^>]*>/g) ?? [];
        expect(buttons.length).toBe(SUPPORTED_LANGUAGES.length);
        for (const tag of buttons) {
            expect(tag).toContain('min-h-11');
            expect(tag).toContain('min-w-11');
            // Horizontal spacing preserved.
            expect(tag).toContain('px-2.5');
        }
    });

    it('keeps the group label and the pressed state of the current language', () => {
        const html = renderToStaticMarkup(<LanguageSwitcher />);
        expect(html).toContain('role="group"');
        expect(html).toContain('aria-label="language.label"');
        expect(html).toContain('aria-pressed="true"');
    });
});
