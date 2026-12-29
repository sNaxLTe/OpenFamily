/**
 * Lot V — pure holiday helpers for planning entries.
 *
 * Everything here reasons on NAIVE LOCAL DAYS ('YYYY-MM-DD'): no timezone
 * conversion ever happens. Day arithmetic uses a UTC scale purely as a
 * calendar (the same trick as myDay.ts / Calendar's naiveDateTimeMs), so
 * leap years and month lengths come from the proleptic Gregorian calendar.
 *
 * Deterministic choices, documented so callers and tests share one definition:
 *  - Scopes are the trio 'always' | 'holidays_only' | 'term_only'. A missing,
 *    null, empty or unknown scope means 'always'.
 *  - skip_public_holidays only counts when strictly `true`; missing, null or
 *    false mean false.
 *  - getPlanningEntryHolidayState decides in EXACTLY this order:
 *      1. 'holidays_only' outside the inclusive school ranges → 'outside-scope';
 *      2. otherwise skip_public_holidays on a public holiday → 'suspended-public'
 *         (whatever the scope: this rule outranks the term_only one);
 *      3. 'term_only' inside the inclusive school ranges → 'suspended-school';
 *      4. otherwise → 'active'.
 *  - School ranges include both their start_date and end_date. Ranges with an
 *    invalid bound never match. An invalid queried date matches no holiday and
 *    no school range.
 *  - naiveDay validates the first 10 chars as a REAL calendar day (leap years
 *    included) and returns '' when they are not.
 *  - appointmentDayPresence uses inclusive local naive dates: a multi-day
 *    appointment appears on every day from its start day through its end day,
 *    times of day ignored. A missing/null/empty end_time means single-day;
 *    an invalid date, an end day before the start day, or a queried day outside
 *    the range all yield null.
 */

export interface PublicHoliday {
    /** Naive local day, 'YYYY-MM-DD' (a datetime is normalized by naiveDay). */
    date: string;
    name: string;
}

export interface SchoolHoliday {
    id?: string;
    /** Inclusive first day of the range, 'YYYY-MM-DD'. */
    start_date: string;
    /** Inclusive last day of the range, 'YYYY-MM-DD'. */
    end_date: string;
    label: string;
    zone: string;
}

export interface PlanningHolidayEntry {
    /** 'always' | 'holidays_only' | 'term_only'; missing/invalid → 'always'. */
    holiday_scope?: string | null;
    /** Only `true` skips public holidays; missing/null → false. */
    skip_public_holidays?: boolean | null;
}

export type EntryHolidayState = 'active' | 'suspended-school' | 'suspended-public' | 'outside-scope';

type HolidayScope = 'always' | 'holidays_only' | 'term_only';

const pad2 = (n: number): string => String(n).padStart(2, '0');

const isLeapYear = (year: number): boolean =>
    (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInMonth = (year: number, month: number): number => {
    if (month === 2) return isLeapYear(year) ? 29 : 28;
    if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
    return 31;
};

/**
 * First 10 chars of `value` validated as a real 'YYYY-MM-DD' calendar day.
 * Time parts are ignored ('2026-12-02T14:30:00' → '2026-12-02'). Returns ''
 * when the value is missing, malformed or not a real day (e.g. 2026-02-30,
 * 2023-02-29).
 */
export const naiveDay = (value: string): string => {
    if (typeof value !== 'string') return '';
    const day = value.slice(0, 10);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!match) return '';
    const year = Number(match[1]);
    const month = Number(match[2]);
    const dayOfMonth = Number(match[3]);
    if (month < 1 || month > 12) return '';
    if (dayOfMonth < 1 || dayOfMonth > daysInMonth(year, month)) return '';
    return day;
};

/** UTC ms of a VALIDATED naive day — a pure calendar scale, never a timezone. */
const naiveDayMs = (day: string): number => {
    const year = Number(day.slice(0, 4));
    const month = Number(day.slice(5, 7));
    const dayOfMonth = Number(day.slice(8, 10));
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    // setUTCFullYear, unlike the Date.UTC factory, reads years 0–99 literally.
    date.setUTCFullYear(year, month - 1, dayOfMonth);
    return date.getTime();
};

/** Whole days between two validated naive days (to − from). */
const naiveDayDiff = (from: string, to: string): number =>
    Math.round((naiveDayMs(to) - naiveDayMs(from)) / 86400000);

/**
 * `day` plus `count` days (negative counts go back), as 'YYYY-MM-DD'.
 * Month, year and leap boundaries are handled by the calendar scale.
 * Returns '' when `day` is not a real day.
 */
export const addNaiveDays = (day: string, count: number): string => {
    const start = naiveDay(day);
    if (!start) return '';
    const date = new Date(naiveDayMs(start));
    date.setUTCDate(date.getUTCDate() + Math.trunc(count));
    return `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
};

/** The public holiday falling on `date` (naive day), or null when none. */
export const publicHolidayOn = (date: string, holidays: PublicHoliday[]): PublicHoliday | null => {
    const day = naiveDay(date);
    if (!day) return null;
    for (const holiday of holidays) {
        if (naiveDay(holiday.date) === day) return holiday;
    }
    return null;
};

/** Every school holiday range covering `date`, both bounds INCLUDED. */
export const schoolHolidaysOn = (date: string, ranges: SchoolHoliday[]): SchoolHoliday[] => {
    const day = naiveDay(date);
    if (!day) return [];
    return ranges.filter((range) => {
        const start = naiveDay(range.start_date);
        const end = naiveDay(range.end_date);
        if (!start || !end) return false;
        // Validated 'YYYY-MM-DD' strings compare chronologically.
        return start <= day && day <= end;
    });
};

/** Missing, null, empty or unknown scope → 'always' (contract default). */
const normalizeHolidayScope = (scope: string | null | undefined): HolidayScope => {
    if (scope === 'always' || scope === 'holidays_only' || scope === 'term_only') return scope;
    return 'always';
};

/**
 * Holiday state of a planning entry on a given day, decided in exactly this
 * order (see the module header):
 *  1. 'holidays_only' outside the inclusive school ranges → 'outside-scope';
 *  2. otherwise skip_public_holidays on a public holiday → 'suspended-public',
 *     whatever the scope;
 *  3. 'term_only' inside the inclusive school ranges → 'suspended-school';
 *  4. otherwise → 'active'.
 */
export const getPlanningEntryHolidayState = (
    entry: PlanningHolidayEntry,
    date: string,
    publicHolidays: PublicHoliday[],
    schoolHolidays: SchoolHoliday[]
): EntryHolidayState => {
    const scope = normalizeHolidayScope(entry.holiday_scope);
    const day = naiveDay(date);
    const inSchoolRanges = day !== '' && schoolHolidaysOn(day, schoolHolidays).length > 0;

    if (scope === 'holidays_only' && !inSchoolRanges) return 'outside-scope';
    if (entry.skip_public_holidays === true && day !== '' && publicHolidayOn(day, publicHolidays) !== null) {
        return 'suspended-public';
    }
    if (scope === 'term_only' && inSchoolRanges) return 'suspended-school';
    return 'active';
};

/** True only when the entry is 'active' on that day. */
export const isPlanningEntryActive = (
    entry: PlanningHolidayEntry,
    date: string,
    publicHolidays: PublicHoliday[],
    schoolHolidays: SchoolHoliday[]
): boolean => getPlanningEntryHolidayState(entry, date, publicHolidays, schoolHolidays) === 'active';

export interface AppointmentDayPresence {
    /** 1-based index of the queried day within the FULL appointment. */
    dayIndex: number;
    /** Inclusive number of days the appointment spans (end − start + 1). */
    totalDays: number;
    /** The appointment started before the queried day. */
    continuesBefore: boolean;
    /** The appointment ends after the queried day. */
    continuesAfter: boolean;
}

/**
 * Presence of an appointment on a naive local day. A multi-day appointment
 * appears on EVERY day from its start day through its end day (both
 * included); times of day are ignored. Returns null when a date is invalid,
 * when the end day precedes the start day, or when the queried day is outside
 * the appointment range. A missing/null/empty end_time means a single-day
 * appointment (dayIndex 1, totalDays 1, no continuation).
 */
export const appointmentDayPresence = (
    appointment: { start_time: string; end_time?: string | null },
    day: string
): AppointmentDayPresence | null => {
    const startDay = naiveDay(appointment.start_time);
    if (!startDay) return null;
    const endDay = appointment.end_time ? naiveDay(appointment.end_time) : startDay;
    if (!endDay || endDay < startDay) return null;
    const queryDay = naiveDay(day);
    if (!queryDay || queryDay < startDay || queryDay > endDay) return null;
    return {
        dayIndex: naiveDayDiff(startDay, queryDay) + 1,
        totalDays: naiveDayDiff(startDay, endDay) + 1,
        continuesBefore: queryDay > startDay,
        continuesAfter: queryDay < endDay,
    };
};

const PUBLIC_HOLIDAY_NAME_KEYS: Record<string, string> = {
    'Jour de l\'an': 'newYear',
    'Lundi de Pâques': 'easterMonday',
    'Fête du Travail': 'mayDay',
    'Fête de la Victoire 1945': 'victory1945',
    'Jeudi de l\'Ascension': 'ascension',
    'Lundi de Pentecôte': 'whitMonday',
    'Fête nationale': 'bastilleDay',
    'Assomption': 'assumption',
    'Toussaint': 'allSaints',
    'Armistice 1918': 'armistice',
    'Noël': 'christmas',
};

/** Stable i18n key for the official French name returned by the server. */
export const publicHolidayNameKey = (holiday: PublicHoliday): string | null =>
    PUBLIC_HOLIDAY_NAME_KEYS[holiday.name] ?? null;
