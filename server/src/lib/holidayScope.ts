/**
 * Whether a planning entry is visible and active on a given day, given the
 * family's school-holiday calendar and the public holidays.
 *
 * Each entry carries a holiday scope (the "trio": 'always', 'term_only',
 * 'holidays_only') and may ask to be skipped on public holidays. The rules,
 * in order:
 *
 * 1. 'holidays_only' outside every school holiday range is outside the scope:
 *    the entry is hidden that day ('outside-scope'), whatever else applies.
 * 2. Otherwise, an entry that skips public holidays is suspended on a public
 *    holiday ('suspended-public'), whatever its scope — even 'holidays_only'
 *    inside a school period, even 'term_only'.
 * 3. Otherwise, 'term_only' during a school holiday range is suspended
 *    ('suspended-school'): school is out, the entry does not run.
 * 4. Everything else is 'active'.
 *
 * Pure module: days are naive 'YYYY-MM-DD' strings, compared as strings;
 * ranges are inclusive of both ends. No database, no network.
 */

/** A school holiday period, both ends inclusive, as naive 'YYYY-MM-DD' days. */
export type SchoolHolidayRange = {
    start_date: string;
    end_date: string;
    label?: string;
    zone?: string;
};

export type EntryHolidayState = 'active' | 'suspended-school' | 'suspended-public' | 'outside-scope';

/** The scopes an entry can carry. */
export type HolidayScope = 'always' | 'term_only' | 'holidays_only';

const KNOWN_SCOPES = new Set<string>(['always', 'term_only', 'holidays_only']);

/**
 * The scope of an entry. A missing or unknown value means 'always', so that
 * entries written before the scope existed keep their old behaviour.
 */
const scopeOf = (value: string | null | undefined): HolidayScope =>
    (typeof value === 'string' && KNOWN_SCOPES.has(value) ? value : 'always') as HolidayScope;

/** True when the day falls inside the range, both ends inclusive. */
const withinRange = (date: string, range: SchoolHolidayRange): boolean =>
    date >= range.start_date && date <= range.end_date;

/** The state of an entry on a day, after the rules above. */
export function getEntryHolidayState(
    entry: { holiday_scope?: string | null; skip_public_holidays?: boolean | null },
    date: string,
    publicHolidays: readonly { date: string }[],
    schoolHolidays: readonly SchoolHolidayRange[],
): EntryHolidayState {
    const scope = scopeOf(entry.holiday_scope);
    const inSchoolHolidays = schoolHolidays.some((range) => withinRange(date, range));
    if (scope === 'holidays_only' && !inSchoolHolidays) return 'outside-scope';
    const skipPublic = entry.skip_public_holidays === true;
    if (skipPublic && publicHolidays.some((holiday) => holiday.date === date)) return 'suspended-public';
    if (scope === 'term_only' && inSchoolHolidays) return 'suspended-school';
    return 'active';
}

/** True only when the entry actually runs that day ('active'). */
export function isEntryActive(
    entry: { holiday_scope?: string | null; skip_public_holidays?: boolean | null },
    date: string,
    publicHolidays: readonly { date: string }[],
    schoolHolidays: readonly SchoolHolidayRange[],
): boolean {
    return getEntryHolidayState(entry, date, publicHolidays, schoolHolidays) === 'active';
}
