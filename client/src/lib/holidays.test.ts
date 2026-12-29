import { describe, expect, it } from 'vitest';
import {
    addNaiveDays,
    appointmentDayPresence,
    getPlanningEntryHolidayState,
    isPlanningEntryActive,
    naiveDay,
    publicHolidayOn,
    schoolHolidaysOn,
    type EntryHolidayState,
    type PlanningHolidayEntry,
    type PublicHoliday,
    type SchoolHoliday,
} from './holidays';

// Fixtures: school range 2026-12-19 → 2027-01-04 inclusive; one public
// holiday OUTSIDE the range (2026-11-11), one INSIDE it (2026-12-25).
const PUBLIC_HOLIDAYS: PublicHoliday[] = [
    { date: '2026-11-11', name: 'Armistice' },
    { date: '2026-12-25', name: 'Noël' },
];

const SCHOOL_HOLIDAYS: SchoolHoliday[] = [
    { id: 'winter', start_date: '2026-12-19', end_date: '2027-01-04', label: 'Vacances d’hiver', zone: 'A' },
];

// The four day kinds the matrix runs on.
const DAYS = {
    normal: '2026-12-10', // neither public nor school
    publicOnly: '2026-11-11', // public, outside school ranges
    schoolOnly: '2026-12-20', // school, not public
    schoolAndPublic: '2026-12-25', // both
} as const;

type DayKind = keyof typeof DAYS;

describe('getPlanningEntryHolidayState — full scope × skip matrix', () => {
    const cases: Array<{
        scope: string;
        skip: boolean;
        expected: Record<DayKind, EntryHolidayState>;
    }> = [
        {
            scope: 'always',
            skip: false,
            expected: { normal: 'active', publicOnly: 'active', schoolOnly: 'active', schoolAndPublic: 'active' },
        },
        {
            scope: 'always',
            skip: true,
            expected: { normal: 'active', publicOnly: 'suspended-public', schoolOnly: 'active', schoolAndPublic: 'suspended-public' },
        },
        {
            scope: 'holidays_only',
            skip: false,
            expected: { normal: 'outside-scope', publicOnly: 'outside-scope', schoolOnly: 'active', schoolAndPublic: 'active' },
        },
        {
            scope: 'holidays_only',
            skip: true,
            // Rule 1 outranks rule 2: outside the school ranges the state is
            // 'outside-scope' even on a public holiday with skip enabled.
            expected: { normal: 'outside-scope', publicOnly: 'outside-scope', schoolOnly: 'active', schoolAndPublic: 'suspended-public' },
        },
        {
            scope: 'term_only',
            skip: false,
            expected: { normal: 'active', publicOnly: 'active', schoolOnly: 'suspended-school', schoolAndPublic: 'suspended-school' },
        },
        {
            scope: 'term_only',
            skip: true,
            // Rule 2 outranks rule 3: on a public holiday the state is
            // 'suspended-public' even inside the school ranges.
            expected: { normal: 'active', publicOnly: 'suspended-public', schoolOnly: 'suspended-school', schoolAndPublic: 'suspended-public' },
        },
    ];

    for (const { scope, skip, expected } of cases) {
        it(`scope=${scope} skip_public_holidays=${skip}`, () => {
            const entry: PlanningHolidayEntry = { holiday_scope: scope, skip_public_holidays: skip };
            for (const kind of Object.keys(DAYS) as DayKind[]) {
                expect(
                    getPlanningEntryHolidayState(entry, DAYS[kind], PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS),
                    `${kind} (${DAYS[kind]})`
                ).toBe(expected[kind]);
            }
        });
    }
});

describe('inclusive school/public boundaries', () => {
    it('school ranges include their start and end days, not the days around', () => {
        expect(schoolHolidaysOn('2026-12-19', SCHOOL_HOLIDAYS)).toHaveLength(1); // start_date
        expect(schoolHolidaysOn('2027-01-04', SCHOOL_HOLIDAYS)).toHaveLength(1); // end_date
        expect(schoolHolidaysOn('2026-12-18', SCHOOL_HOLIDAYS)).toHaveLength(0); // day before
        expect(schoolHolidaysOn('2027-01-05', SCHOOL_HOLIDAYS)).toHaveLength(0); // day after
    });

    it('a public holiday matches its exact day only', () => {
        expect(publicHolidayOn('2026-12-25', PUBLIC_HOLIDAYS)?.name).toBe('Noël');
        expect(publicHolidayOn('2026-12-24', PUBLIC_HOLIDAYS)).toBeNull();
        expect(publicHolidayOn('2026-12-26', PUBLIC_HOLIDAYS)).toBeNull();
    });

    it('the entry state flips exactly on the range bounds', () => {
        const termOnly: PlanningHolidayEntry = { holiday_scope: 'term_only' };
        expect(getPlanningEntryHolidayState(termOnly, '2026-12-18', [], SCHOOL_HOLIDAYS)).toBe('active');
        expect(getPlanningEntryHolidayState(termOnly, '2026-12-19', [], SCHOOL_HOLIDAYS)).toBe('suspended-school');
        expect(getPlanningEntryHolidayState(termOnly, '2027-01-04', [], SCHOOL_HOLIDAYS)).toBe('suspended-school');
        expect(getPlanningEntryHolidayState(termOnly, '2027-01-05', [], SCHOOL_HOLIDAYS)).toBe('active');

        const holidaysOnly: PlanningHolidayEntry = { holiday_scope: 'holidays_only' };
        expect(getPlanningEntryHolidayState(holidaysOnly, '2026-12-18', [], SCHOOL_HOLIDAYS)).toBe('outside-scope');
        expect(getPlanningEntryHolidayState(holidaysOnly, '2026-12-19', [], SCHOOL_HOLIDAYS)).toBe('active');
        expect(getPlanningEntryHolidayState(holidaysOnly, '2027-01-04', [], SCHOOL_HOLIDAYS)).toBe('active');
        expect(getPlanningEntryHolidayState(holidaysOnly, '2027-01-05', [], SCHOOL_HOLIDAYS)).toBe('outside-scope');
    });
});

describe('missing or invalid entry fields', () => {
    it('a fully missing entry defaults to always / no skip → always active', () => {
        for (const day of Object.values(DAYS)) {
            expect(getPlanningEntryHolidayState({}, day, PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe('active');
        }
    });

    it('null fields behave like missing ones', () => {
        const entry: PlanningHolidayEntry = { holiday_scope: null, skip_public_holidays: null };
        expect(getPlanningEntryHolidayState(entry, '2026-12-25', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe('active');
        expect(getPlanningEntryHolidayState(entry, '2026-12-10', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe('active');
    });

    it('an unknown or empty scope falls back to always', () => {
        for (const scope of ['', 'bogus', 'ALWAYS', 'term']) {
            const entry: PlanningHolidayEntry = { holiday_scope: scope };
            expect(getPlanningEntryHolidayState(entry, '2026-12-20', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe('active');
            expect(getPlanningEntryHolidayState(entry, '2026-12-10', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe('active');
        }
    });

    it('an invalid scope still honors skip_public_holidays (fallback = always)', () => {
        const entry: PlanningHolidayEntry = { holiday_scope: 'bogus', skip_public_holidays: true };
        expect(getPlanningEntryHolidayState(entry, '2026-11-11', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe('suspended-public');
        expect(getPlanningEntryHolidayState(entry, '2026-12-10', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe('active');
    });

    it('skip_public_holidays: false explicitly never suspends', () => {
        const entry: PlanningHolidayEntry = { skip_public_holidays: false };
        expect(getPlanningEntryHolidayState(entry, '2026-11-11', PUBLIC_HOLIDAYS, [])).toBe('active');
    });
});

describe('isPlanningEntryActive', () => {
    it('is true only for the active state', () => {
        expect(isPlanningEntryActive({}, '2026-12-10', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(true);
        expect(isPlanningEntryActive({ holiday_scope: 'holidays_only' }, '2026-12-20', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(true);
        expect(isPlanningEntryActive({ holiday_scope: 'holidays_only' }, '2026-12-10', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(false); // outside-scope
        expect(isPlanningEntryActive({ holiday_scope: 'term_only' }, '2026-12-20', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(false); // suspended-school
        expect(isPlanningEntryActive({ skip_public_holidays: true }, '2026-11-11', PUBLIC_HOLIDAYS, SCHOOL_HOLIDAYS)).toBe(false); // suspended-public
    });
});

describe('publicHolidayOn / schoolHolidaysOn', () => {
    it('normalizes datetimes on both sides', () => {
        expect(publicHolidayOn('2026-12-25T00:00:00', PUBLIC_HOLIDAYS)?.name).toBe('Noël');
        expect(publicHolidayOn('2026-12-25', [{ date: '2026-12-25T00:00:00', name: 'X' }])?.name).toBe('X');
        expect(schoolHolidaysOn('2026-12-20T15:00:00', SCHOOL_HOLIDAYS)).toHaveLength(1);
    });

    it('returns null / empty for invalid days or empty lists', () => {
        expect(publicHolidayOn('garbage', PUBLIC_HOLIDAYS)).toBeNull();
        expect(publicHolidayOn('2026-12-25', [])).toBeNull();
        expect(schoolHolidaysOn('garbage', SCHOOL_HOLIDAYS)).toEqual([]);
        expect(schoolHolidaysOn('2026-12-20', [])).toEqual([]);
    });

    it('ignores school ranges with an invalid bound', () => {
        const broken: SchoolHoliday[] = [
            { start_date: '2026-02-30', end_date: '2026-12-24', label: 'broken', zone: 'A' },
            { start_date: '2026-12-01', end_date: 'nope', label: 'broken', zone: 'A' },
        ];
        expect(schoolHolidaysOn('2026-12-20', broken)).toEqual([]);
    });

    it('returns every covering range when ranges overlap', () => {
        const overlapping: SchoolHoliday[] = [
            ...SCHOOL_HOLIDAYS,
            { id: 'extra', start_date: '2026-12-01', end_date: '2026-12-31', label: 'Chevauchement', zone: 'B' },
        ];
        expect(schoolHolidaysOn('2026-12-20', overlapping).map((range) => range.id)).toEqual(['winter', 'extra']);
        expect(schoolHolidaysOn('2026-12-10', overlapping).map((range) => range.id)).toEqual(['extra']);
    });
});

describe('naiveDay', () => {
    it('keeps the first 10 chars when they are a real day', () => {
        expect(naiveDay('2026-12-02')).toBe('2026-12-02');
        expect(naiveDay('2026-12-02T14:30:00')).toBe('2026-12-02');
        expect(naiveDay('2026-12-02 14:30:00')).toBe('2026-12-02');
        expect(naiveDay('2024-02-29T00:00:00.000Z')).toBe('2024-02-29');
    });

    it('rejects impossible or malformed days', () => {
        expect(naiveDay('2023-02-29')).toBe(''); // not a leap year
        expect(naiveDay('2026-02-29')).toBe('');
        expect(naiveDay('2024-02-30')).toBe('');
        expect(naiveDay('2026-04-31')).toBe('');
        expect(naiveDay('2026-13-01')).toBe('');
        expect(naiveDay('2026-00-10')).toBe('');
        expect(naiveDay('2026-01-00')).toBe('');
        expect(naiveDay('2026-1-05')).toBe(''); // not zero-padded
        expect(naiveDay('02/12/2026')).toBe('');
        expect(naiveDay('2026-12')).toBe('');
        expect(naiveDay('')).toBe('');
        expect(naiveDay('garbage')).toBe('');
    });

    it('accepts the 29th of February only on real leap years', () => {
        expect(naiveDay('2024-02-29')).toBe('2024-02-29'); // divisible by 4
        expect(naiveDay('2000-02-29')).toBe('2000-02-29'); // divisible by 400
        expect(naiveDay('1900-02-29')).toBe(''); // divisible by 100 but not 400
        expect(naiveDay('2100-02-29')).toBe('');
    });
});

describe('addNaiveDays', () => {
    it('crosses month and year boundaries', () => {
        expect(addNaiveDays('2026-01-31', 1)).toBe('2026-02-01');
        expect(addNaiveDays('2026-03-30', 1)).toBe('2026-03-31');
        expect(addNaiveDays('2026-03-31', 1)).toBe('2026-04-01');
        expect(addNaiveDays('2026-04-30', 1)).toBe('2026-05-01');
        expect(addNaiveDays('2026-12-31', 1)).toBe('2027-01-01');
        expect(addNaiveDays('2026-01-01', -1)).toBe('2025-12-31');
        expect(addNaiveDays('2026-12-02', 0)).toBe('2026-12-02');
        expect(addNaiveDays('2026-12-02', 30)).toBe('2027-01-01');
    });

    it('handles leap day boundaries', () => {
        expect(addNaiveDays('2024-02-28', 1)).toBe('2024-02-29'); // leap year
        expect(addNaiveDays('2024-02-29', 1)).toBe('2024-03-01');
        expect(addNaiveDays('2023-02-28', 1)).toBe('2023-03-01'); // not a leap year
        expect(addNaiveDays('2024-03-01', -1)).toBe('2024-02-29');
        expect(addNaiveDays('2023-03-01', -1)).toBe('2023-02-28');
    });

    it('accepts datetimes and rejects invalid days', () => {
        expect(addNaiveDays('2026-12-31T23:00:00', 1)).toBe('2027-01-01');
        expect(addNaiveDays('2026-02-30', 1)).toBe('');
        expect(addNaiveDays('garbage', 1)).toBe('');
    });
});

describe('appointmentDayPresence — single-day appointment', () => {
    const appointment = { start_time: '2026-12-02T09:00:00', end_time: '2026-12-02T10:30:00' };

    it('marks the day itself as 1/1 without continuation', () => {
        expect(appointmentDayPresence(appointment, '2026-12-02')).toEqual({
            dayIndex: 1,
            totalDays: 1,
            continuesBefore: false,
            continuesAfter: false,
        });
    });

    it('treats a missing or null end_time as single-day', () => {
        const expected = { dayIndex: 1, totalDays: 1, continuesBefore: false, continuesAfter: false };
        expect(appointmentDayPresence({ start_time: '2026-12-02T09:00:00' }, '2026-12-02')).toEqual(expected);
        expect(appointmentDayPresence({ start_time: '2026-12-02T09:00:00', end_time: null }, '2026-12-02')).toEqual(expected);
    });

    it('returns null on the days around', () => {
        expect(appointmentDayPresence(appointment, '2026-12-01')).toBeNull();
        expect(appointmentDayPresence(appointment, '2026-12-03')).toBeNull();
    });
});

describe('appointmentDayPresence — 4-day appointment (2026-12-02 → 2026-12-05 inclusive)', () => {
    const appointment = { start_time: '2026-12-02T09:00:00', end_time: '2026-12-05T18:00:00' };

    it('first day: index 1, continues after only', () => {
        expect(appointmentDayPresence(appointment, '2026-12-02')).toEqual({
            dayIndex: 1,
            totalDays: 4,
            continuesBefore: false,
            continuesAfter: true,
        });
    });

    it('middle days: indexes 2 and 3, continues both ways', () => {
        expect(appointmentDayPresence(appointment, '2026-12-03')).toEqual({
            dayIndex: 2,
            totalDays: 4,
            continuesBefore: true,
            continuesAfter: true,
        });
        expect(appointmentDayPresence(appointment, '2026-12-04')).toEqual({
            dayIndex: 3,
            totalDays: 4,
            continuesBefore: true,
            continuesAfter: true,
        });
    });

    it('last day: index 4, continues before only', () => {
        expect(appointmentDayPresence(appointment, '2026-12-05')).toEqual({
            dayIndex: 4,
            totalDays: 4,
            continuesBefore: true,
            continuesAfter: false,
        });
    });

    it('returns null outside the range', () => {
        expect(appointmentDayPresence(appointment, '2026-12-01')).toBeNull();
        expect(appointmentDayPresence(appointment, '2026-12-06')).toBeNull();
    });

    it('accepts a datetime as the queried day', () => {
        expect(appointmentDayPresence(appointment, '2026-12-03T12:00:00')?.dayIndex).toBe(2);
    });

    it('ignores times of day: late evening → early morning spans 2 days', () => {
        const overnight = { start_time: '2026-12-02T23:00:00', end_time: '2026-12-03T01:00:00' };
        expect(appointmentDayPresence(overnight, '2026-12-02')).toEqual({
            dayIndex: 1,
            totalDays: 2,
            continuesBefore: false,
            continuesAfter: true,
        });
        expect(appointmentDayPresence(overnight, '2026-12-03')).toEqual({
            dayIndex: 2,
            totalDays: 2,
            continuesBefore: true,
            continuesAfter: false,
        });
    });

    it('spans month and year boundaries inclusively', () => {
        const crossing = { start_time: '2026-12-30T09:00:00', end_time: '2027-01-02T18:00:00' };
        expect(appointmentDayPresence(crossing, '2026-12-30')).toEqual({
            dayIndex: 1,
            totalDays: 4,
            continuesBefore: false,
            continuesAfter: true,
        });
        expect(appointmentDayPresence(crossing, '2026-12-31')).toEqual({
            dayIndex: 2,
            totalDays: 4,
            continuesBefore: true,
            continuesAfter: true,
        });
        expect(appointmentDayPresence(crossing, '2027-01-02')).toEqual({
            dayIndex: 4,
            totalDays: 4,
            continuesBefore: true,
            continuesAfter: false,
        });
        expect(appointmentDayPresence(crossing, '2027-01-03')).toBeNull();
    });
});

describe('appointmentDayPresence — invalid input', () => {
    it('returns null for invalid dates or an inverted range', () => {
        expect(appointmentDayPresence({ start_time: 'garbage' }, '2026-12-02')).toBeNull();
        expect(appointmentDayPresence({ start_time: '2026-02-30T09:00:00' }, '2026-03-01')).toBeNull();
        expect(appointmentDayPresence({ start_time: '2026-12-02T09:00:00', end_time: 'nope' }, '2026-12-02')).toBeNull();
        expect(
            appointmentDayPresence({ start_time: '2026-12-05T09:00:00', end_time: '2026-12-02T18:00:00' }, '2026-12-03')
        ).toBeNull();
        expect(appointmentDayPresence({ start_time: '2026-12-02T09:00:00' }, 'garbage')).toBeNull();
        expect(appointmentDayPresence({ start_time: '2026-12-02T09:00:00' }, '2026-02-30')).toBeNull();
    });
});
