/**
 * T3 — Budget drill-down prefill (annual view -> Report Explorer).
 *
 * Pure helpers that build and parse the filter prefill produced when the user
 * taps a month of the annual 12-month chart or a category of the annual
 * limits list. The prefill is handed to the Explorer as navigation state
 * (React props), so it is merged into the report config BEFORE the first
 * render/fetch — never as a split switch after mount.
 *
 * Category names stay as array entries end-to-end. ReportExplorer sends them
 * as repeated singular `category` query params so a name containing a comma
 * is never split; the server keeps its legacy comma-joined syntax as well.
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export type ReportPrefillType = 'expenses' | 'income' | 'net';
export type ReportPrefillSplit = 'month' | 'category' | 'member';

/** The subset of the report config a drill-down prefill controls. */
export interface ReportPrefill {
    preset: 'custom';
    startDate: string; // yyyy-MM-dd
    endDate: string;   // yyyy-MM-dd
    type: ReportPrefillType;
    split: ReportPrefillSplit;
    categories: string[];
}

export interface DateBounds {
    start: string; // yyyy-MM-dd
    end: string;   // yyyy-MM-dd
}

// ─── Date math (pure, timezone-independent) ───────────────────────────────────

const pad2 = (n: number): string => String(n).padStart(2, '0');

const isLeapYear = (year: number): boolean =>
    (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** Number of days in a 1-based month (month 1 = January). */
const daysInMonth = (year: number, month: number): number => {
    if (month === 2) return isLeapYear(year) ? 29 : 28;
    return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
};

// A year must format as exactly four digits ("yyyy") to stay a valid
// yyyy-MM-dd date string, hence the 1000-9999 bounds.
const isValidYear = (year: number): boolean =>
    Number.isInteger(year) && year >= 1000 && year <= 9999;

const isValidMonth = (month: number): boolean =>
    Number.isInteger(month) && month >= 1 && month <= 12;

// ─── Bounds ───────────────────────────────────────────────────────────────────

/** First/last day of a 1-based month. Returns null for an invalid month/year. */
export const monthBounds = (year: number, month: number): DateBounds | null => {
    if (!isValidYear(year) || !isValidMonth(month)) return null;
    return {
        start: `${year}-${pad2(month)}-01`,
        end: `${year}-${pad2(month)}-${pad2(daysInMonth(year, month))}`,
    };
};

/** First/last day of a calendar year. Returns null for an invalid year. */
export const yearBounds = (year: number): DateBounds | null => {
    if (!isValidYear(year)) return null;
    return { start: `${year}-01-01`, end: `${year}-12-31` };
};

// ─── Builders ─────────────────────────────────────────────────────────────────

/**
 * Month drill-down: custom range = first/last day of that month, split by
 * month, expenses. Uses explicit dates so a viewed year different from the
 * current one works (no preset resolution).
 */
export const buildMonthPrefill = (year: number, month: number): ReportPrefill | null => {
    const bounds = monthBounds(year, month);
    if (!bounds) return null;
    return {
        preset: 'custom',
        startDate: bounds.start,
        endDate: bounds.end,
        type: 'expenses',
        split: 'month',
        categories: [],
    };
};

/**
 * Category drill-down: custom range = the whole viewed year, split by
 * category, filtered to that one category, expenses. Every raw name is kept
 * whole as a single array entry: commas, leading/trailing whitespace, blank
 * legacy values and NFC/NFD variants must survive the round trip unchanged.
 */
export const buildCategoriesPrefill = (year: number, categories: readonly string[]): ReportPrefill | null => {
    const bounds = yearBounds(year);
    const names = [...new Set(categories)];
    if (!bounds || names.length === 0) return null;
    return {
        preset: 'custom',
        startDate: bounds.start,
        endDate: bounds.end,
        type: 'expenses',
        split: 'category',
        categories: names,
    };
};

/** Single-category convenience wrapper kept for the existing annual limits. */
export const buildCategoryPrefill = (year: number, category: string): ReportPrefill | null =>
    buildCategoriesPrefill(year, [category]);

/** Append exact category names to a report request, commas included. */
export const appendExactCategoryParams = (
    params: URLSearchParams,
    categories: readonly string[]
): void => {
    for (const category of categories) params.append('category', category);
};
