import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// react-i18next keeps its real exports (i18n/index.ts needs initReactI18next);
// only useTranslation is stubbed so assertions see translation KEYS.
vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
    };
});

// Mock the data hooks at the module boundary: the real ones pull lib/api
// (localStorage at import time in node) and the WebSocket context.
const state = vi.hoisted(() => ({ unreadCount: 3 }));

vi.mock('../../hooks/useNotifications', () => ({
    useNotifications: () => ({
        unreadCount: state.unreadCount,
        notifications: [],
        fetchNotifications: vi.fn(),
        fetchUnreadCount: vi.fn(),
        markAsRead: vi.fn(),
        markAllAsRead: vi.fn(),
    }),
}));

vi.mock('../../hooks/useWebSocketUpdates', () => ({ useWebSocketUpdates: vi.fn() }));

import { NotificationBell } from './NotificationBell';

const renderBell = (): string =>
    renderToStaticMarkup(
        <MemoryRouter>
            <NotificationBell />
        </MemoryRouter>,
    );

beforeEach(() => {
    state.unreadCount = 3;
});

// The panel only renders when open (portal, client-side), so these tests lock
// the closed-bell contract: the badge count must stay in the accessible name.
describe('NotificationBell trigger (panel closed)', () => {
    it('keeps the accessible count of the badge in the bell name', () => {
        const html = renderBell();
        const button = html.match(/<button[^>]*>/)?.[0] ?? '';
        expect(button).toContain('aria-label="title — 3"');
        expect(button).toContain('aria-expanded="false"');
        expect(button).toContain('aria-haspopup="dialog"');
        expect(button).toContain('aria-controls');
        // The visible badge still shows the same count.
        expect(html).toContain('>3</span>');
    });

    it('announces no count and renders no badge when everything is read', () => {
        state.unreadCount = 0;
        const html = renderBell();
        expect(html).toContain('aria-label="title"');
        expect(html).not.toContain('aria-label="title —');
        expect(html).not.toContain('>0</span>');
    });
});
