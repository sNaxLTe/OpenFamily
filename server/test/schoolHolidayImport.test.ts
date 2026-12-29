import { describe, expect, it } from 'vitest';
import {
    SCHOOL_HOLIDAYS_ENDPOINT,
    buildSchoolHolidayImportUrl,
    parseSchoolHolidayRecords,
    parseSchoolYear,
} from '../src/lib/schoolHolidayImport';

// The official school-holiday calendar (data.education.gouv.fr, ODS v2):
// URL building, school-year validation, and defensive parsing of the records
// into inclusive Europe/Paris calendar-day ranges.

const ZONE = 'B' as const;
const SCHOOL_YEAR = '2026-2027';

/** A record as the portal publishes it (one row per academy). */
const row = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    description: 'Vacances de la Toussaint',
    population: '-',
    start_date: '2026-10-16T22:00:00+00:00',
    end_date: '2026-11-01T23:00:00+00:00',
    location: 'Reims',
    zones: 'Zone B',
    annee_scolaire: SCHOOL_YEAR,
    ...overrides,
});

const payloadOf = (results: unknown[]): unknown => ({ total_count: results.length, results });

describe('SCHOOL_HOLIDAYS_ENDPOINT', () => {
    it('is the official dataset endpoint', () => {
        expect(SCHOOL_HOLIDAYS_ENDPOINT).toBe(
            'https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-en-calendrier-scolaire/records',
        );
    });
});

describe('buildSchoolHolidayImportUrl', () => {
    it('filters by school year and zone, with limit=100', () => {
        const url = buildSchoolHolidayImportUrl(ZONE, SCHOOL_YEAR);
        expect(url.startsWith(`${SCHOOL_HOLIDAYS_ENDPOINT}?`)).toBe(true);
        const parsed = new URL(url);
        expect(parsed.searchParams.get('where')).toBe('annee_scolaire = "2026-2027" AND zones = "Zone B"');
        expect(parsed.searchParams.get('limit')).toBe('100');
    });

    it('URL-encodes the filter', () => {
        const url = buildSchoolHolidayImportUrl(ZONE, SCHOOL_YEAR);
        expect(url).toContain('where=');
        expect(url).toContain('%22'); // the double quotes of the ODS filter
        expect(url).not.toContain(' "');
        expect(url).toContain('limit=100');
    });

    it('builds the filter for each zone', () => {
        for (const zone of ['A', 'B', 'C'] as const) {
            const parsed = new URL(buildSchoolHolidayImportUrl(zone, '2025-2026'));
            expect(parsed.searchParams.get('where')).toBe(`annee_scolaire = "2025-2026" AND zones = "Zone ${zone}"`);
        }
    });

    it('adds a non-negative offset for pagination and rejects invalid offsets', () => {
        const parsed = new URL(buildSchoolHolidayImportUrl(ZONE, SCHOOL_YEAR, 100));
        expect(parsed.searchParams.get('offset')).toBe('100');
        expect(new URL(buildSchoolHolidayImportUrl(ZONE, SCHOOL_YEAR)).searchParams.get('offset')).toBeNull();
        expect(() => buildSchoolHolidayImportUrl(ZONE, SCHOOL_YEAR, -1)).toThrow(RangeError);
        expect(() => buildSchoolHolidayImportUrl(ZONE, SCHOOL_YEAR, 1.5)).toThrow(RangeError);
    });
});

describe('parseSchoolYear', () => {
    it('accepts YYYY-YYYY with consecutive years', () => {
        expect(parseSchoolYear('2026-2027')).toBe('2026-2027');
        expect(parseSchoolYear('1999-2000')).toBe('1999-2000');
        expect(parseSchoolYear('2099-2100')).toBe('2099-2100');
    });

    it('rejects non-consecutive or malformed years', () => {
        expect(parseSchoolYear('2026-2028')).toBeNull();
        expect(parseSchoolYear('2026-2026')).toBeNull();
        expect(parseSchoolYear('2027-2026')).toBeNull();
        expect(parseSchoolYear('2026/2027')).toBeNull();
        expect(parseSchoolYear('2026-2027 ')).toBeNull();
        expect(parseSchoolYear(' 2026-2027')).toBeNull();
        expect(parseSchoolYear('26-2027')).toBeNull();
        expect(parseSchoolYear('2026-27')).toBeNull();
        expect(parseSchoolYear('')).toBeNull();
    });

    it('rejects non-strings', () => {
        expect(parseSchoolYear(null)).toBeNull();
        expect(parseSchoolYear(undefined)).toBeNull();
        expect(parseSchoolYear(20262027)).toBeNull();
        expect(parseSchoolYear(['2026-2027'])).toBeNull();
        expect(parseSchoolYear({ year: '2026-2027' })).toBeNull();
    });
});

describe('parseSchoolHolidayRecords', () => {
    it('converts the real 2026-2027 Zone B Toussaint sample to inclusive Paris days', () => {
        // Published start 2026-10-16T22:00:00Z = midnight in Paris on the
        // 17th; published end 2026-11-01T23:00:00Z = midnight in Paris on
        // the return day (2 November), so the last day is 1 November.
        const ranges = parseSchoolHolidayRecords(payloadOf([row()]), ZONE, SCHOOL_YEAR);
        expect(ranges).toEqual([
            {
                start_date: '2026-10-17',
                end_date: '2026-11-01',
                label: 'Vacances de la Toussaint',
                zone: 'B',
            },
        ]);
    });

    it('deduplicates identical academy rows of the same holiday', () => {
        const ranges = parseSchoolHolidayRecords(
            payloadOf([
                row({ location: 'Reims' }),
                row({ location: 'Aix-Marseille' }),
                row({ location: 'Amiens' }),
                row({ location: 'Nancy-Metz' }),
            ]),
            ZONE,
            SCHOOL_YEAR,
        );
        expect(ranges).toHaveLength(1);
        expect(ranges[0].start_date).toBe('2026-10-17');
        expect(ranges[0].end_date).toBe('2026-11-01');
    });

    it('converts the real Noël sample across the year boundary', () => {
        const ranges = parseSchoolHolidayRecords(
            payloadOf([row({
                description: 'Vacances de Noël',
                start_date: '2026-12-18T23:00:00+00:00',
                end_date: '2027-01-03T23:00:00+00:00',
            })]),
            ZONE,
            SCHOOL_YEAR,
        );
        expect(ranges).toEqual([
            { start_date: '2026-12-19', end_date: '2027-01-03', label: 'Vacances de Noël', zone: 'B' },
        ]);
    });

    it('turns a zero-length instant pair into a one-day bridge', () => {
        // 2027-05-06T22:00:00Z is midnight in Paris on 2027-05-07, for both
        // instants: the bridge day itself.
        const ranges = parseSchoolHolidayRecords(
            payloadOf([row({
                description: 'Pont de l\'Ascension',
                start_date: '2027-05-06T22:00:00+00:00',
                end_date: '2027-05-06T22:00:00+00:00',
            })]),
            ZONE,
            SCHOOL_YEAR,
        );
        expect(ranges).toEqual([
            { start_date: '2027-05-07', end_date: '2027-05-07', label: 'Pont de l\'Ascension', zone: 'B' },
        ]);
    });

    it('accepts the bare zone spelling and rejects the other zones', () => {
        expect(parseSchoolHolidayRecords(payloadOf([row({ zones: 'B' })]), ZONE, SCHOOL_YEAR)).toHaveLength(1);
        expect(parseSchoolHolidayRecords(payloadOf([row({ zones: 'Zone A' })]), ZONE, SCHOOL_YEAR)).toEqual([]);
        expect(parseSchoolHolidayRecords(payloadOf([row({ zones: 'A' })]), ZONE, SCHOOL_YEAR)).toEqual([]);
        expect(parseSchoolHolidayRecords(payloadOf([row({ zones: 'Zone C' })]), ZONE, SCHOOL_YEAR)).toEqual([]);
        expect(parseSchoolHolidayRecords(payloadOf([row({ zones: undefined })]), ZONE, SCHOOL_YEAR)).toEqual([]);
    });

    it('rejects rows of another school year', () => {
        expect(parseSchoolHolidayRecords(
            payloadOf([row({ annee_scolaire: '2025-2026' })]),
            ZONE,
            SCHOOL_YEAR,
        )).toEqual([]);
        expect(parseSchoolHolidayRecords(
            payloadOf([row({ annee_scolaire: undefined })]),
            ZONE,
            SCHOOL_YEAR,
        )).toEqual([]);
    });

    it('skips malformed rows', () => {
        const badRows: unknown[] = [
            null,
            'not-an-object',
            42,
            row({ description: undefined }),
            row({ description: '' }),
            row({ description: '   ' }),
            row({ description: 'x'.repeat(256) }),
            row({ description: 42 }),
            row({ start_date: undefined }),
            row({ end_date: undefined }),
            row({ start_date: 'not-a-date' }),
            row({ end_date: 'not-a-date' }),
            row({ start_date: '2026-02-30T00:00:00Z' }), // Date.parse would normalize it
            row({ start_date: '2026-13-01T00:00:00Z' }),
            row({ start_date: '2026-10-16 22:00:00' }), // no T, no zone
            row({ start_date: '2026-10-16T22:00:00' }), // no zone
            row({ start_date: 1792200000000 }),
            row({ end_date: '2026-11-01T25:00:00+00:00' }),
        ];
        expect(parseSchoolHolidayRecords(payloadOf(badRows), ZONE, SCHOOL_YEAR)).toEqual([]);
    });

    it('accepts a 255-character description', () => {
        const ranges = parseSchoolHolidayRecords(
            payloadOf([row({ description: 'x'.repeat(255) })]),
            ZONE,
            SCHOOL_YEAR,
        );
        expect(ranges).toHaveLength(1);
        expect(ranges[0].label).toHaveLength(255);
    });

    it('skips negative ranges (end day before start day)', () => {
        const ranges = parseSchoolHolidayRecords(
            payloadOf([row({
                start_date: '2026-11-01T23:00:00+00:00', // Paris day 2026-11-02
                end_date: '2026-10-16T22:00:00+00:00', // Paris day 2026-10-17
            })]),
            ZONE,
            SCHOOL_YEAR,
        );
        expect(ranges).toEqual([]);
    });

    it('returns an empty list for payloads without a results array', () => {
        for (const payload of [null, undefined, 'x', 42, {}, { results: null }, { results: {} }, { results: 'x' }]) {
            expect(parseSchoolHolidayRecords(payload, ZONE, SCHOOL_YEAR)).toEqual([]);
        }
        expect(parseSchoolHolidayRecords({ results: [] }, ZONE, SCHOOL_YEAR)).toEqual([]);
    });

    it('preserves genuinely different ranges with the same label', () => {
        const ranges = parseSchoolHolidayRecords(
            payloadOf([
                row({
                    description: 'Vacances de Noël',
                    start_date: '2026-12-18T23:00:00+00:00',
                    end_date: '2027-01-03T23:00:00+00:00',
                }),
                row({
                    description: 'Vacances de Noël',
                    start_date: '2026-12-19T23:00:00+00:00',
                    end_date: '2027-01-04T23:00:00+00:00',
                    zones: 'B',
                }),
            ]),
            ZONE,
            SCHOOL_YEAR,
        );
        expect(ranges).toHaveLength(2);
        expect(ranges[0].start_date).toBe('2026-12-19');
        expect(ranges[1].start_date).toBe('2026-12-20');
    });

    it('sorts by start date, then label, then end date', () => {
        const ranges = parseSchoolHolidayRecords(
            payloadOf([
                row({
                    description: 'Vacances de Noël',
                    start_date: '2026-12-18T23:00:00+00:00',
                    end_date: '2027-01-03T23:00:00+00:00',
                }),
                row({
                    description: 'Pont de l\'Ascension',
                    start_date: '2027-05-06T22:00:00+00:00',
                    end_date: '2027-05-06T22:00:00+00:00',
                }),
                row(), // Toussaint, 2026-10-17..2026-11-01
                row({ description: 'AAA même jour', location: 'Metz' }),
                row({
                    description: 'Vacances de la Toussaint',
                    end_date: '2026-10-20T22:00:00+00:00', // shorter: ends 2026-10-20
                    location: 'Strasbourg',
                }),
            ]),
            ZONE,
            SCHOOL_YEAR,
        );
        expect(ranges.map((range) => [range.start_date, range.label, range.end_date])).toEqual([
            ['2026-10-17', 'AAA même jour', '2026-11-01'],
            ['2026-10-17', 'Vacances de la Toussaint', '2026-10-20'],
            ['2026-10-17', 'Vacances de la Toussaint', '2026-11-01'],
            ['2026-12-19', 'Vacances de Noël', '2027-01-03'],
            ['2027-05-07', 'Pont de l\'Ascension', '2027-05-07'],
        ]);
    });
});
