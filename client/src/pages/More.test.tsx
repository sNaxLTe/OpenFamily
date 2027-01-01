import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// react-i18next keeps its real exports (i18n/index.ts, pulled in through
// lib/utils, needs initReactI18next); only useTranslation is stubbed.
vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'en' },
        }),
    };
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        user: { id: 'user-1', name: 'Test User', email: 'test@example.com' },
        logout: () => {},
        isModuleEnabled: () => true,
    }),
}));

vi.mock('../contexts/ThemeContext', () => ({
    useTheme: () => ({ setTheme: () => {}, actualTheme: 'light' }),
}));

import More from './More';

const renderMore = (): string =>
    renderToString(
        <MemoryRouter>
            <More />
        </MemoryRouter>
    );

describe('More bottom-bar switches', () => {
    it('uses a real 44px-tall target button (h-11) while keeping the 28px pill look (h-7 w-12)', () => {
        const html = renderMore();
        const switchTags = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
        expect(switchTags.length).toBeGreaterThan(0);
        for (const tag of switchTags) {
            // The button box itself is the target: 44px tall, 48px wide…
            expect(tag).toContain('h-11');
            expect(tag).toContain('w-12');
            // …with negative margins that preserve the old row geometry.
            expect(tag).toContain('-mx-2');
            expect(tag).toContain('-my-4');
            expect(tag).toContain('aria-checked');
        }
        // The visible pill is unchanged: 28px tall, 48px wide, sliding knob.
        expect(html).toContain('h-7 w-12 rounded-full');
        expect(html).toContain('h-5 w-5 rounded-full bg-white shadow');
    });

    it('keeps the switch accessible name and role', () => {
        const html = renderMore();
        expect(html).toContain('role="switch"');
        expect(html).toMatch(/role="switch"[^>]*aria-label="[^"]+"/);
    });

    it('uses an h2 for the bottom-bar card title (no heading level skipped after the layout h1)', () => {
        const html = renderMore();
        expect(html).toContain('<h2');
        expect(html).toContain('bottomBar.title');
        expect(html).not.toContain('<h3');
    });

    it('gives every switch row a min-h-11 so adjacent 44px hit boxes cannot overlap', () => {
        const html = renderMore();
        const rowTags = html.match(/<li class="[^"]*py-2\.5[^"]*"/g) ?? [];
        expect(rowTags.length).toBeGreaterThan(0);
        for (const tag of rowTags) {
            expect(tag).toContain('min-h-11');
        }
    });
});
