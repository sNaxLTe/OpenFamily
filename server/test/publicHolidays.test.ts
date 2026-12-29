import { describe, expect, it } from 'vitest';
import { getPublicHolidays } from '../src/lib/publicHolidays';

// The eleven metropolitan jours fériés, computed from Easter rather than
// stored: fixed days, Easter Monday (+1), Ascension (+39), Whit Monday (+50).

const datesOf = (year: number): string[] => getPublicHolidays(year).map((holiday) => holiday.date);
const dayOf = (year: number, name: string): string | undefined =>
    getPublicHolidays(year).find((holiday) => holiday.name === name)?.date;

describe('getPublicHolidays', () => {
    it('returns all 11 holidays of a known leap year (2024), sorted', () => {
        expect(getPublicHolidays(2024)).toEqual([
            { date: '2024-01-01', name: 'Jour de l\'an' },
            { date: '2024-04-01', name: 'Lundi de Pâques' },
            { date: '2024-05-01', name: 'Fête du Travail' },
            { date: '2024-05-08', name: 'Fête de la Victoire 1945' },
            { date: '2024-05-09', name: 'Jeudi de l\'Ascension' },
            { date: '2024-05-20', name: 'Lundi de Pentecôte' },
            { date: '2024-07-14', name: 'Fête nationale' },
            { date: '2024-08-15', name: 'Assomption' },
            { date: '2024-11-01', name: 'Toussaint' },
            { date: '2024-11-11', name: 'Armistice 1918' },
            { date: '2024-12-25', name: 'Noël' },
        ]);
    });

    it('computes Easter across leap-year rules (2000 leap, 1900 not, 2024 leap)', () => {
        // Easter Sunday: 2000-04-23, 1900-04-15, 2024-03-31.
        expect(dayOf(2000, 'Lundi de Pâques')).toBe('2000-04-24');
        expect(dayOf(1900, 'Lundi de Pâques')).toBe('1900-04-16');
        expect(dayOf(2024, 'Lundi de Pâques')).toBe('2024-04-01');
        expect(dayOf(2000, 'Jeudi de l\'Ascension')).toBe('2000-06-01');
        expect(dayOf(2000, 'Lundi de Pentecôte')).toBe('2000-06-12');
        for (const year of [1900, 2000, 2024]) {
            expect(getPublicHolidays(year)).toHaveLength(11);
        }
    });

    it('computes an early Easter (22 March: 1761, 2285)', () => {
        expect(dayOf(1761, 'Lundi de Pâques')).toBe('1761-03-23');
        expect(dayOf(2285, 'Lundi de Pâques')).toBe('2285-03-23');
        expect(dayOf(2285, 'Jeudi de l\'Ascension')).toBe('2285-04-30');
        expect(dayOf(2285, 'Lundi de Pentecôte')).toBe('2285-05-11');
    });

    it('computes a late Easter (25 April: 1943, 2038)', () => {
        expect(dayOf(1943, 'Lundi de Pâques')).toBe('1943-04-26');
        expect(dayOf(2038, 'Lundi de Pâques')).toBe('2038-04-26');
        expect(dayOf(2038, 'Jeudi de l\'Ascension')).toBe('2038-06-03');
        expect(dayOf(2038, 'Lundi de Pentecôte')).toBe('2038-06-14');
    });

    it('sorts by date even when an early Easter reorders the spring holidays', () => {
        // In 2285 Ascension (30 April) precedes May 1st and Whit Monday
        // (11 May) follows May 8th: declaration order is not date order.
        expect(datesOf(2285)).toEqual([
            '2285-01-01',
            '2285-03-23',
            '2285-04-30',
            '2285-05-01',
            '2285-05-08',
            '2285-05-11',
            '2285-07-14',
            '2285-08-15',
            '2285-11-01',
            '2285-11-11',
            '2285-12-25',
        ]);
        for (const year of [1583, 1761, 1900, 1943, 2000, 2024, 2038, 2285, 4099]) {
            const dates = datesOf(year);
            expect([...dates].sort(), `year ${year}`).toEqual(dates);
        }
    });

    it('accepts the boundary years 1583 and 4099', () => {
        expect(datesOf(1583)).toContain('1583-04-11'); // Easter 1583-04-10
        expect(datesOf(4099)).toContain('4099-04-20'); // Easter 4099-04-19
        expect(getPublicHolidays(1583)).toHaveLength(11);
        expect(getPublicHolidays(4099)).toHaveLength(11);
    });

    it('throws a RangeError outside 1583..4099 or for a non-integer year', () => {
        expect(() => getPublicHolidays(1582)).toThrow(RangeError);
        expect(() => getPublicHolidays(4100)).toThrow(RangeError);
        expect(() => getPublicHolidays(0)).toThrow(RangeError);
        expect(() => getPublicHolidays(-2024)).toThrow(RangeError);
        expect(() => getPublicHolidays(2024.5)).toThrow(RangeError);
        expect(() => getPublicHolidays(NaN)).toThrow(RangeError);
        expect(() => getPublicHolidays(Infinity)).toThrow(RangeError);
    });
});
