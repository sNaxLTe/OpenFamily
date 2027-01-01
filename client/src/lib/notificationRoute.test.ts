import { describe, expect, it } from 'vitest';
import { notificationRoute, safeInternalUrl } from './notificationRoute';

describe('safeInternalUrl', () => {
    it('accepts an internal path, with or without a query string', () => {
        expect(safeInternalUrl('/calendar')).toBe('/calendar');
        expect(safeInternalUrl('/calendar?edit=birthday-abc-2026')).toBe('/calendar?edit=birthday-abc-2026');
        expect(safeInternalUrl('/')).toBe('/');
    });

    it('trims surrounding whitespace', () => {
        expect(safeInternalUrl('  /family  ')).toBe('/family');
    });

    it('refuses protocol-relative and absolute URLs (they would leave the app)', () => {
        expect(safeInternalUrl('//evil.example/x')).toBeNull();
        expect(safeInternalUrl('https://evil.example/x')).toBeNull();
        expect(safeInternalUrl('http://evil.example')).toBeNull();
        expect(safeInternalUrl('/\\evil.example/x')).toBeNull();
        expect(safeInternalUrl('/safe\n//evil.example')).toBeNull();
        expect(safeInternalUrl('/safe\u0000path')).toBeNull();
    });

    it('refuses anything that is not a path', () => {
        expect(safeInternalUrl('calendar')).toBeNull();
        expect(safeInternalUrl('')).toBeNull();
        expect(safeInternalUrl(null)).toBeNull();
        expect(safeInternalUrl(undefined)).toBeNull();
    });
});

describe('notificationRoute', () => {
    it('prefers the notification own safe internal URL over the type-based route', () => {
        expect(notificationRoute({ type: 'birthday', url: '/calendar?edit=birthday-abc-2026' }))
            .toBe('/calendar?edit=birthday-abc-2026');
        expect(notificationRoute({ type: 'appointment_reminder', url: '/calendar?edit=apt-1%3A2026-12-29' }))
            .toBe('/calendar?edit=apt-1%3A2026-12-29');
        // A family notification with its own path does not go to /family.
        expect(notificationRoute({ type: 'family_join_request', url: '/family' })).toBe('/family');
    });

    it('ignores an unsafe URL and falls back to the type-based route', () => {
        expect(notificationRoute({ type: 'appointment_reminder', url: '//evil.example/x' })).toBe('/calendar');
        expect(notificationRoute({ type: 'family_join_request', url: 'https://evil.example' })).toBe('/family');
        expect(notificationRoute({ type: 'task_reminder', url: 'not-a-path' })).toBe('/tasks');
    });

    it('keeps the historical type-based fallback when there is no URL (older rows)', () => {
        expect(notificationRoute({ type: 'birthday', url: null })).toBe('/');
        expect(notificationRoute({ type: 'family_ownership_transferred' })).toBe('/family');
        expect(notificationRoute({ type: 'task_reminder' })).toBe('/tasks');
        expect(notificationRoute({ type: 'appointment_reminder' })).toBe('/calendar');
        expect(notificationRoute({ type: 'shopping_reminder' })).toBe('/shopping');
        expect(notificationRoute({ type: 'meal_plan' })).toBe('/meal-planning');
        expect(notificationRoute({ type: 'recipe_sync' })).toBe('/recipes');
        expect(notificationRoute({ type: 'budget_reminder' })).toBe('/budget');
        expect(notificationRoute({ type: 'schedule_entry' })).toBe('/planning');
        expect(notificationRoute({ type: 'planning_notice' })).toBe('/planning');
        expect(notificationRoute({ type: '' })).toBe('/');
        expect(notificationRoute({})).toBe('/');
    });
});
