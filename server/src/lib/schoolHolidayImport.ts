/**
 * Import of the official French school-holiday calendar (calendrier
 * scolaire) from the open-data portal of the ministère de l'Éducation
 * nationale, dataset « fr-en-calendrier-scolaire » (Opendatasoft v2 API).
 *
 * The dataset publishes one row per academy, so the same holiday appears
 * once per academy of a zone: rows are filtered again here (year, zone),
 * converted to naive calendar days, deduplicated and sorted. Pure module:
 * the parsing and the day conversion (Intl, Europe/Paris) need no database
 * and no network — fetching the URL is the caller's job.
 *
 * The portal timestamps the END of a holiday at midnight on the RETURN day:
 * a holiday that runs « from Saturday 17 October to Sunday 1 November
 * inclusive » is published as start 2026-10-16T22:00:00Z (midnight in
 * Paris, start day) and end 2026-11-01T23:00:00Z (midnight in Paris on the
 * return day, Monday 2 November). The inclusive last day is therefore the
 * Paris day of the end instant minus one; a zero-length instant pair (start
 * and end on the same Paris day) is a one-day bridge (« pont »).
 */

import type { SchoolHolidayRange } from './holidayScope';

// Re-exported so callers of the import (routes, tests) can name the range
// type from this module alone; a type-only re-export, erased at runtime.
export type { SchoolHolidayRange } from './holidayScope';

/** The official endpoint of the dataset, Opendatasoft « explore » API v2.1. */
export const SCHOOL_HOLIDAYS_ENDPOINT =
    'https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-en-calendrier-scolaire/records';

/** The three metropolitan school zones. */
export type SchoolZone = 'A' | 'B' | 'C';

/** The zone the calendar days are read in: the portal publishes Paris time. */
const PARIS_ZONE = 'Europe/Paris';

/** ODS caps one page at 100 rows. The route follows offsets until total_count. */
export const SCHOOL_HOLIDAYS_PAGE_SIZE = 100;
const PAGE_SIZE = String(SCHOOL_HOLIDAYS_PAGE_SIZE);

/**
 * The URL that fetches the rows of one zone and one school year, filtered
 * server-side (ODS v2 « where ») so only the wanted records come back.
 */
export function buildSchoolHolidayImportUrl(zone: SchoolZone, schoolYear: string, offset = 0): string {
    if (!Number.isInteger(offset) || offset < 0) throw new RangeError('offset must be a non-negative integer');
    const params = new URLSearchParams();
    params.set('where', `annee_scolaire = "${schoolYear}" AND zones = "Zone ${zone}"`);
    params.set('limit', PAGE_SIZE);
    if (offset > 0) params.set('offset', String(offset));
    return `${SCHOOL_HOLIDAYS_ENDPOINT}?${params.toString()}`;
}

/**
 * A school year as the portal writes it: 'YYYY-YYYY' with consecutive years
 * ('2026-2027'). Anything else — another shape, a repeated or skipped year,
 * a non-string — is rejected with null.
 */
export function parseSchoolYear(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const match = /^(\d{4})-(\d{4})$/.exec(value);
    if (!match) return null;
    return Number(match[2]) === Number(match[1]) + 1 ? value : null;
}

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const daysInMonth = (year: number, month: number): number =>
    (month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]);

// An ISO 8601 instant with an explicit zone: '2026-10-16T22:00:00+00:00', 'Z' allowed.
const ISO_INSTANT =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|([+-])(\d{2}):?(\d{2}))$/;

/**
 * An ISO instant as a Date, or null. The components are range-checked first:
 * Date.parse alone normalizes some impossible days (30 February becomes
 * 2 March) instead of rejecting them.
 */
const parseInstant = (value: unknown): Date | null => {
    if (typeof value !== 'string') return null;
    const match = ISO_INSTANT.exec(value);
    if (!match) return null;
    const [, year, month, day, hour, minute, second = '0', , , offsetHour, offsetMinute] = match;
    const y = Number(year);
    const mo = Number(month);
    const d = Number(day);
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
    if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
    if (offsetHour !== undefined && (Number(offsetHour) > 23 || Number(offsetMinute) > 59)) return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms);
};

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: PARIS_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

/** The calendar day an instant falls on in Europe/Paris, 'YYYY-MM-DD'. */
const parisDay = (instant: Date): string => {
    const parts: Record<string, string> = {};
    for (const part of dayFormatter.formatToParts(instant)) {
        if (part.type !== 'literal') parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}`;
};

/** The day after (or before) a calendar day: a pure date sum, no zone involved. */
const addDays = (day: string, days: number): string => {
    const [year, month, date] = day.split('-').map(Number);
    const moved = new Date(Date.UTC(year, month - 1, date + days));
    return `${pad(moved.getUTCFullYear(), 4)}-${pad(moved.getUTCMonth() + 1)}-${pad(moved.getUTCDate())}`;
};

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The portal writes the zone as 'Zone B'; a bare 'B' is accepted too. */
const zoneMatches = (value: unknown, zone: SchoolZone): boolean =>
    value === `Zone ${zone}` || value === zone;

/**
 * The school-holiday ranges of one zone and one school year, read from a
 * payload of the official endpoint. Defensive: anything that is not exactly
 * the expected shape is skipped, not trusted. Rows are filtered again by
 * school year and zone, converted to inclusive Paris calendar days (the end
 * instant is midnight on the return day, so the last day is the day before;
 * a zero-length pair is a one-day bridge), deduplicated across academy rows
 * and sorted by start day, label, end day.
 */
export function parseSchoolHolidayRecords(
    payload: unknown,
    zone: SchoolZone,
    schoolYear: string,
): SchoolHolidayRange[] {
    if (typeof payload !== 'object' || payload === null) return [];
    const results = (payload as { results?: unknown }).results;
    if (!Array.isArray(results)) return [];

    const seen = new Set<string>();
    const ranges: SchoolHolidayRange[] = [];
    for (const row of results) {
        if (typeof row !== 'object' || row === null) continue;
        const record = row as Record<string, unknown>;
        if (record.annee_scolaire !== schoolYear) continue;
        if (!zoneMatches(record.zones, zone)) continue;

        const label = typeof record.description === 'string' ? record.description.trim() : '';
        if (label === '' || label.length > 255) continue;

        const start = parseInstant(record.start_date);
        const end = parseInstant(record.end_date);
        if (start === null || end === null) continue;

        const startDay = parisDay(start);
        const endDay = parisDay(end);
        let startDate: string;
        let endDate: string;
        if (endDay > startDay) {
            // The end instant is midnight on the return day: the holiday
            // itself ends the day before, inclusive.
            startDate = startDay;
            endDate = addDays(endDay, -1);
        } else if (endDay === startDay) {
            // Zero-length pair: a one-day bridge (« pont »).
            startDate = startDay;
            endDate = startDay;
        } else {
            continue; // Negative range: not a holiday.
        }

        const key = JSON.stringify([label, startDate, endDate, zone]);
        if (seen.has(key)) continue;
        seen.add(key);
        ranges.push({ start_date: startDate, end_date: endDate, label, zone });
    }

    return ranges.sort((a, b) =>
        compare(a.start_date, b.start_date)
        || compare(a.label ?? '', b.label ?? '')
        || compare(a.end_date, b.end_date));
}
