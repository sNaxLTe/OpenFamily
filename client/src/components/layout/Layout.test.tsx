import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// Server-side render of the real Layout in a node environment: the browser
// modules it touches (api, contexts, bell…) are mocked at the module boundary,
// everything else (navigation, overlay hook, history-aware overlay) is real.
// react-i18next keeps its real exports (i18n/index.ts, pulled in through
// lib/utils, needs initReactI18next); only useTranslation is stubbed.
vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, options?: { date?: string }) => (options?.date ? `${key}[${options.date}]` : key),
            i18n: { language: 'en' },
        }),
    };
});

vi.mock('../../contexts/AuthContext', () => ({
    useAuth: () => ({
        logout: () => {},
        isModuleEnabled: () => true,
        user: { id: 'user-1', name: 'Test User' },
    }),
}));

vi.mock('../../contexts/ThemeContext', () => ({
    useTheme: () => ({ setTheme: () => {}, actualTheme: 'light' }),
}));

const presence = vi.hoisted(() => ({ depth: 0 }));
vi.mock('../../lib/overlayPresence', () => ({
    useOverlayPresence: () => ({ open: presence.depth > 0, depth: presence.depth }),
}));

vi.mock('../ui/NotificationBell', () => ({ NotificationBell: () => null }));
vi.mock('../app/DemoBanner', () => ({ DemoBanner: () => null }));
vi.mock('../app/MagicInput', () => ({ MagicInputButton: () => null }));
vi.mock('../app/WelcomeSetup', () => ({ default: () => null }));

import Layout, { OfflineBanner, formatCachedAt, isFabHiddenByOverlay } from './Layout';
import { clearLastApiCacheStatus, notifyApiCacheStatus } from '../../lib/swCache';

const renderLayout = (): string =>
    renderToString(
        <MemoryRouter>
            <Layout>
                <div>page</div>
            </Layout>
        </MemoryRouter>
    );

beforeEach(() => {
    presence.depth = 0;
    // The memoized cache status is module state: reset it between tests.
    clearLastApiCacheStatus();
});

describe('quick-actions panel (closed by default)', () => {
    it('keeps the panel mounted but inert, so its links are not focusable', () => {
        const html = renderLayout();
        // The panel and its links are still in the DOM (transitions preserved)…
        expect(html).toContain('id="quick-actions-panel"');
        expect(html).toContain('href="/shopping"');
        // …but the panel tag carries the inert attribute.
        const panelTag = html.match(/<div[^>]*id="quick-actions-panel"[^>]*>/)?.[0] ?? '';
        expect(panelTag).toContain('inert');
        expect(panelTag).toContain('role="dialog"');
    });

    it('wires aria-expanded and aria-controls on the FAB', () => {
        const html = renderLayout();
        const fabTag = html.match(/<button[^>]*aria-controls="quick-actions-panel"[^>]*>/)?.[0] ?? '';
        expect(fabTag).toContain('aria-expanded="false"');
        expect(fabTag).toContain('aria-label="quickActions.title"');
    });

    it('shows no offline banner before any cache status event', () => {
        expect(renderLayout()).not.toContain('role="status"');
    });

    it('initializes the banner from the memoized status (event emitted BEFORE mount — offline reload)', () => {
        // Simulates /api/auth/me failing before the layout mounted: the window
        // event was missed, but the memoized status must still raise the banner.
        notifyApiCacheStatus({ offline: true, cachedAt: '2026-12-02T14:03:00.000Z', endpoint: '/api/auth/me' });
        const html = renderLayout();
        expect(html).toContain('role="status"');
        expect(html).toContain('offline.banner');
        expect(html).toContain('offline.readOnly');
    });

    it('stays hidden when the memoized status is a live answer', () => {
        notifyApiCacheStatus({ offline: false, cachedAt: null, endpoint: '/api/auth/me' });
        expect(renderLayout()).not.toContain('role="status"');
    });
});

describe('FAB vs overlay presence', () => {
    it('masks the FAB while a sheet holds the overlay presence', () => {
        presence.depth = 1;
        const html = renderLayout();
        expect(html).not.toContain('app-fab');
        // The quick-actions panel itself is unaffected.
        expect(html).toContain('id="quick-actions-panel"');
    });

    it('keeps the FAB when no overlay is present', () => {
        expect(renderLayout()).toContain('app-fab');
    });

    it('isFabHiddenByOverlay: depth>0 hides, except while quick-actions is open', () => {
        expect(isFabHiddenByOverlay(0, false)).toBe(false);
        expect(isFabHiddenByOverlay(1, false)).toBe(true);
        expect(isFabHiddenByOverlay(2, false)).toBe(true);
        // The quick-actions FAB itself stays usable while its panel is open.
        expect(isFabHiddenByOverlay(1, true)).toBe(false);
        expect(isFabHiddenByOverlay(0, true)).toBe(false);
    });
});

describe('OfflineBanner', () => {
    it('renders nothing without a status or on a live answer', () => {
        expect(renderToString(<OfflineBanner status={null} language="en" />)).toBe('');
        expect(
            renderToString(<OfflineBanner status={{ offline: false, cachedAt: null, endpoint: '/api/x' }} language="en" />)
        ).toBe('');
    });

    it('announces offline data with a readable cachedAt timestamp and read-only notice', () => {
        const html = renderToString(
            <OfflineBanner
                status={{ offline: true, cachedAt: '2026-12-02T14:03:00.000Z', endpoint: '/api/x' }}
                language="en"
            />
        );
        expect(html).toContain('role="status"');
        expect(html).toContain('offline.banner');
        expect(html).toContain('offline.readOnly');
        // The cachedAt key is interpolated with the formatted date…
        expect(html).toMatch(/offline\.cachedAt\[[^\]]*2026[^\]]*\]/);
        // …and no animation class is added.
        expect(html).not.toContain('animate-');
        expect(html).not.toContain('transition-');
    });

    it('omits the cachedAt sentence when the answer never arrived', () => {
        const html = renderToString(
            <OfflineBanner status={{ offline: true, cachedAt: null, endpoint: '/api/x' }} language="en" />
        );
        expect(html).toContain('offline.banner');
        expect(html).toContain('offline.readOnly');
        expect(html).not.toContain('offline.cachedAt[');
    });
});

describe('formatCachedAt', () => {
    it('formats an ISO timestamp into a readable date', () => {
        const formatted = formatCachedAt('2026-12-02T14:03:00.000Z', 'en');
        expect(formatted).toContain('2026');
        expect(formatted).not.toBe('2026-12-02T14:03:00.000Z');
    });

    it('falls back to the raw value for an invalid timestamp', () => {
        expect(formatCachedAt('not-a-date', 'en')).toBe('not-a-date');
    });
});
