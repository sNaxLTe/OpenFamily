/**
 * Metropolitan French public holidays (jours fériés), computed rather than
 * stored: eleven days a year, eight fixed and three tied to Easter Sunday
 * (Easter Monday +1, Ascension Thursday +39, Whit Monday +50). Alsace
 * and Moselle have two more (Good Friday, 26 December); they are out of scope
 * here, as are the overseas collectivities.
 *
 * Pure module: no database, no network, no dependency. Days are naive
 * 'YYYY-MM-DD' strings, summed as UTC calendar days so that no timezone or
 * DST rule can shift them.
 */

export interface PublicHoliday {
    /** The calendar day of the holiday, 'YYYY-MM-DD'. */
    date: string;
    /** The official French name of the holiday. */
    name: string;
}

/**
 * The years this module accepts. 1583 is the first year of the Gregorian
 * calendar (and of the Gauss/Meeus Easter computation below); 4099 is a sane
 * planning horizon, far beyond any budget or calendar entry a family types.
 */
export const MIN_PUBLIC_HOLIDAY_YEAR = 1583;
export const MAX_PUBLIC_HOLIDAY_YEAR = 4099;

const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

/** A UTC instant as a naive calendar day, 'YYYY-MM-DD'. */
const dayOf = (ms: number): string => {
    const date = new Date(ms);
    return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
};

/**
 * Easter Sunday of a Gregorian year, as a UTC instant at midnight, after the
 * Gauss/Meeus algorithm (the Butcher-Meeus form). Deterministic: no table, no
 * approximation, valid for every year in the accepted range.
 */
const easterSunday = (year: number): number => {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = March, 4 = April
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return Date.UTC(year, month - 1, day);
};

/**
 * The eleven metropolitan public holidays of a year, sorted by date. Throws a
 * RangeError for a non-integer year or one outside 1583..4099.
 */
export function getPublicHolidays(year: number): PublicHoliday[] {
    if (!Number.isInteger(year) || year < MIN_PUBLIC_HOLIDAY_YEAR || year > MAX_PUBLIC_HOLIDAY_YEAR) {
        throw new RangeError(
            `getPublicHolidays: year must be an integer between ${MIN_PUBLIC_HOLIDAY_YEAR} `
            + `and ${MAX_PUBLIC_HOLIDAY_YEAR}, got ${String(year)}`,
        );
    }
    const easter = easterSunday(year);
    const fixed = (monthDay: string, name: string): PublicHoliday => ({
        date: `${pad(year, 4)}-${monthDay}`,
        name,
    });
    const fromEaster = (offset: number, name: string): PublicHoliday => ({
        date: dayOf(easter + offset * DAY_MS),
        name,
    });
    const holidays: PublicHoliday[] = [
        fixed('01-01', 'Jour de l\'an'),
        fromEaster(1, 'Lundi de Pâques'),
        fixed('05-01', 'Fête du Travail'),
        fixed('05-08', 'Fête de la Victoire 1945'),
        fromEaster(39, 'Jeudi de l\'Ascension'),
        fromEaster(50, 'Lundi de Pentecôte'),
        fixed('07-14', 'Fête nationale'),
        fixed('08-15', 'Assomption'),
        fixed('11-01', 'Toussaint'),
        fixed('11-11', 'Armistice 1918'),
        fixed('12-25', 'Noël'),
    ];
    // Easter moves its three holidays across March..June: with an early
    // Easter, Ascension can precede May 1st and Whit Monday follow May 8th,
    // so the list is sorted rather than trusting the declaration order.
    return holidays.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
