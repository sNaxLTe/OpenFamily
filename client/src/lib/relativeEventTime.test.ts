import { describe, expect, it } from 'vitest';
import { formatRelativeEventTime } from './relativeEventTime';

const NOW = new Date(2026, 11, 30, 12, 0, 0);
const clean = (value: string | null) => value?.replace(/[\u00a0\u202f]/g, ' ') ?? null;
const at = (day: string, time = '12:00:00') => `${day}T${time}`;

describe('formatRelativeEventTime', () => {
    it('uses short French minute, hour, tomorrow and day labels', () => {
        expect(clean(formatRelativeEventTime(at('2026-12-30', '12:45:00'), NOW, { locale: 'fr-FR' }))).toBe('dans 45 min');
        expect(clean(formatRelativeEventTime(at('2026-12-30', '14:00:00'), NOW, { locale: 'fr-FR' }))).toBe('dans 2 h');
        expect(clean(formatRelativeEventTime(at('2026-12-31'), NOW, { locale: 'fr-FR' }))).toBe('demain');
        expect(clean(formatRelativeEventTime(at('2027-01-02'), NOW, { locale: 'fr-FR' }))).toBe('dans 3 j');
    });

    it('handles minute/hour and day boundaries deterministically', () => {
        expect(clean(formatRelativeEventTime(at('2026-12-30', '12:59:00'), NOW, { locale: 'fr-FR' }))).toBe('dans 59 min');
        expect(clean(formatRelativeEventTime(at('2026-12-30', '13:00:00'), NOW, { locale: 'fr-FR' }))).toBe('dans 1 h');
        expect(clean(formatRelativeEventTime(at('2026-12-31', '11:59:00'), NOW, { locale: 'fr-FR' }))).toBe('dans 24 h');
        expect(clean(formatRelativeEventTime(at('2026-12-31', '12:00:00'), NOW, { locale: 'fr-FR' }))).toBe('demain');
    });

    it('uses calendar days for all-day events, including today', () => {
        expect(clean(formatRelativeEventTime(at('2026-12-30', '00:00:00'), NOW, { allDay: true, locale: 'fr-FR' }))).toBe('aujourd’hui');
        expect(clean(formatRelativeEventTime(at('2026-12-31', '00:00:00'), NOW, { allDay: true, locale: 'fr-FR' }))).toBe('demain');
        expect(clean(formatRelativeEventTime(at('2027-01-02', '00:00:00'), NOW, { allDay: true, locale: 'fr-FR' }))).toBe('dans 3 j');
        expect(formatRelativeEventTime(at('2026-12-29', '00:00:00'), NOW, { allDay: true, locale: 'fr-FR' })).toBeNull();
    });

    it('returns null for past, ongoing or invalid timed events', () => {
        expect(formatRelativeEventTime(at('2026-12-30', '12:00:00'), NOW, { locale: 'fr-FR' })).toBeNull();
        expect(formatRelativeEventTime(at('2026-12-30', '11:59:00'), NOW, { locale: 'fr-FR' })).toBeNull();
        expect(formatRelativeEventTime('not-a-date', NOW, { locale: 'fr-FR' })).toBeNull();
        expect(formatRelativeEventTime('2026-02-30T12:00:00', NOW, { locale: 'fr-FR' })).toBeNull();
    });

    it('localizes through Intl in all eight shipped languages', () => {
        const locales = ['fr-FR', 'en-US', 'de-DE', 'es-ES', 'ca-ES', 'pt-BR', 'ru-RU', 'zh-CN'];
        for (const locale of locales) {
            const expected = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' }).format(45, 'minute');
            expect(formatRelativeEventTime(at('2026-12-30', '12:45:00'), NOW, { locale })).toBe(expected);
        }
        expect(clean(formatRelativeEventTime(at('2026-12-30', '12:45:00'), NOW, { locale: 'en-US' }))).toBe('in 45 min.');
        expect(clean(formatRelativeEventTime(at('2026-12-31'), NOW, { locale: 'zh-CN' }))).toBe('明天');
    });
});
