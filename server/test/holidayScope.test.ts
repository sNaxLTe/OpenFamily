import { describe, expect, it } from 'vitest';
import { getEntryHolidayState, isEntryActive } from '../src/lib/holidayScope';
import type { EntryHolidayState, SchoolHolidayRange } from '../src/lib/holidayScope';

// The state of a budget entry on a day: scope trio ('always', 'term_only',
// 'holidays_only') × skip_public_holidays × inside/outside school holidays,
// with public holidays able to suspend any scope.

const PUBLIC_HOLIDAYS = [{ date: '2026-11-11' }, { date: '2026-12-25' }];

const SCHOOL_HOLIDAYS: SchoolHolidayRange[] = [
    { start_date: '2026-12-19', end_date: '2027-01-04', label: 'Vacances de Noël', zone: 'B' },
];

// Four canonical days: inside/outside the school range × public/plain.
const IN_SCHOOL_PLAIN = '2026-12-24';
const OUT_SCHOOL_PLAIN = '2026-11-10';
const IN_SCHOOL_PUBLIC = '2026-12-25';
const OUT_SCHOOL_PUBLIC = '2026-11-11';

const state = (
    entry: { holiday_scope?: string | null; skip_public_holidays?: boolean | null },
    date: string,
): EntryHolidayState => getEntryHolidayState(entry, date, PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS);

describe('getEntryHolidayState: scope × skip × school period', () => {
    it('covers the full trio × public skip × in/out school period on a plain day', () => {
        const cases: Array<[
            string | null | undefined,
            boolean | null | undefined,
            string,
            EntryHolidayState,
        ]> = [
            ['always', false, IN_SCHOOL_PLAIN, 'active'],
            ['always', false, OUT_SCHOOL_PLAIN, 'active'],
            ['always', true, IN_SCHOOL_PLAIN, 'active'],
            ['always', true, OUT_SCHOOL_PLAIN, 'active'],
            ['term_only', false, IN_SCHOOL_PLAIN, 'suspended-school'],
            ['term_only', false, OUT_SCHOOL_PLAIN, 'active'],
            ['term_only', true, IN_SCHOOL_PLAIN, 'suspended-school'],
            ['term_only', true, OUT_SCHOOL_PLAIN, 'active'],
            ['holidays_only', false, IN_SCHOOL_PLAIN, 'active'],
            ['holidays_only', false, OUT_SCHOOL_PLAIN, 'outside-scope'],
            ['holidays_only', true, IN_SCHOOL_PLAIN, 'active'],
            ['holidays_only', true, OUT_SCHOOL_PLAIN, 'outside-scope'],
        ];
        for (const [scope, skip, date, expected] of cases) {
            expect(
                state({ holiday_scope: scope, skip_public_holidays: skip }, date),
                `scope=${String(scope)} skip=${String(skip)} date=${date}`,
            ).toBe(expected);
        }
    });

    it('suspends any scope on a skipped public holiday, inside or outside school period', () => {
        const cases: Array<[
            string,
            string,
            EntryHolidayState,
        ]> = [
            ['always', IN_SCHOOL_PUBLIC, 'suspended-public'],
            ['always', OUT_SCHOOL_PUBLIC, 'suspended-public'],
            ['term_only', IN_SCHOOL_PUBLIC, 'suspended-public'],
            ['term_only', OUT_SCHOOL_PUBLIC, 'suspended-public'],
            // Even 'holidays_only' is suspended-public on a skipped public
            // holiday while inside a school period.
            ['holidays_only', IN_SCHOOL_PUBLIC, 'suspended-public'],
            // …but outside every school period it stays hidden, not suspended.
            ['holidays_only', OUT_SCHOOL_PUBLIC, 'outside-scope'],
        ];
        for (const [scope, date, expected] of cases) {
            expect(
                state({ holiday_scope: scope, skip_public_holidays: true }, date),
                `scope=${scope} date=${date}`,
            ).toBe(expected);
        }
    });

    it('leaves a public holiday active when the entry does not skip it', () => {
        expect(state({ holiday_scope: 'always', skip_public_holidays: false }, IN_SCHOOL_PUBLIC)).toBe('active');
        expect(state({ holiday_scope: 'always', skip_public_holidays: false }, OUT_SCHOOL_PUBLIC)).toBe('active');
        expect(state({ holiday_scope: 'term_only', skip_public_holidays: false }, IN_SCHOOL_PUBLIC)).toBe('suspended-school');
        expect(state({ holiday_scope: 'term_only', skip_public_holidays: false }, OUT_SCHOOL_PUBLIC)).toBe('active');
        expect(state({ holiday_scope: 'holidays_only', skip_public_holidays: false }, IN_SCHOOL_PUBLIC)).toBe('active');
        expect(state({ holiday_scope: 'holidays_only', skip_public_holidays: false }, OUT_SCHOOL_PUBLIC)).toBe('outside-scope');
    });
});

describe('getEntryHolidayState: inclusive boundaries', () => {
    it('counts the first and last day of a school range as inside', () => {
        const termOnly = { holiday_scope: 'term_only' };
        expect(state(termOnly, '2026-12-19')).toBe('suspended-school'); // start_date
        expect(state(termOnly, '2027-01-04')).toBe('suspended-school'); // end_date
        expect(state(termOnly, '2026-12-18')).toBe('active'); // day before
        expect(state(termOnly, '2027-01-05')).toBe('active'); // day after

        const holidaysOnly = { holiday_scope: 'holidays_only' };
        expect(state(holidaysOnly, '2026-12-19')).toBe('active');
        expect(state(holidaysOnly, '2027-01-04')).toBe('active');
        expect(state(holidaysOnly, '2026-12-18')).toBe('outside-scope');
        expect(state(holidaysOnly, '2027-01-05')).toBe('outside-scope');
    });

    it('recognises a day inside any of several school ranges', () => {
        const ranges: SchoolHolidayRange[] = [
            { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Toussaint' },
            { start_date: '2026-12-19', end_date: '2027-01-04', label: 'Noël' },
        ];
        const entry = { holiday_scope: 'term_only' };
        expect(getEntryHolidayState(entry, '2026-10-20', [], ranges)).toBe('suspended-school');
        expect(getEntryHolidayState(entry, '2026-12-24', [], ranges)).toBe('suspended-school');
        expect(getEntryHolidayState(entry, '2026-11-10', [], ranges)).toBe('active');
    });
});

describe('getEntryHolidayState: missing or invalid fields', () => {
    it('treats a missing scope as always and a missing skip as false', () => {
        expect(state({}, OUT_SCHOOL_PLAIN)).toBe('active');
        expect(state({}, IN_SCHOOL_PLAIN)).toBe('active');
        expect(state({ holiday_scope: null, skip_public_holidays: null }, IN_SCHOOL_PLAIN)).toBe('active');
        expect(state({ holiday_scope: undefined, skip_public_holidays: undefined }, OUT_SCHOOL_PUBLIC)).toBe('active');
    });

    it('treats an unknown scope as always, keeping the skip rule', () => {
        expect(state({ holiday_scope: 'bogus' }, OUT_SCHOOL_PLAIN)).toBe('active');
        expect(state({ holiday_scope: 'bogus' }, IN_SCHOOL_PLAIN)).toBe('active');
        expect(state({ holiday_scope: 'bogus', skip_public_holidays: true }, OUT_SCHOOL_PUBLIC)).toBe('suspended-public');
        expect(state({ holiday_scope: '' }, OUT_SCHOOL_PLAIN)).toBe('active');
        expect(state({ holiday_scope: 'ALWAYS' }, OUT_SCHOOL_PLAIN)).toBe('active');
    });

    it('ignores non-boolean skip values', () => {
        expect(state({ skip_public_holidays: null }, OUT_SCHOOL_PUBLIC)).toBe('active');
        expect(
            getEntryHolidayState(
                { skip_public_holidays: 'yes' as unknown as boolean },
                OUT_SCHOOL_PUBLIC,
                PUBLIC_HOLIDAYS,
                SCHOOL_HOLIDAYS,
            ),
        ).toBe('active');
    });
});

describe('isEntryActive', () => {
    it('is true only for the active state', () => {
        expect(isEntryActive({ holiday_scope: 'always' }, IN_SCHOOL_PLAIN, PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(true);
        expect(isEntryActive({ holiday_scope: 'term_only' }, IN_SCHOOL_PLAIN, PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(false);
        expect(isEntryActive(
            { holiday_scope: 'always', skip_public_holidays: true },
            IN_SCHOOL_PUBLIC,
            PUBLIC_HOLIDAYS,
            SCHOOL_HOLIDAYS,
        )).toBe(false);
        expect(isEntryActive({ holiday_scope: 'holidays_only' }, OUT_SCHOOL_PLAIN, PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(false);
        expect(isEntryActive({}, OUT_SCHOOL_PLAIN, PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(true);
    });
});
