export const CATEGORY_PALETTE_LIGHT = [
    '#2563eb', '#059669', '#b45309', '#7c3aed', '#0f766e',
    '#4f46e5', '#0e7490', '#4d7c0f', '#92400e', '#64748b',
] as const;

export const CATEGORY_PALETTE_DARK = [
    '#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#2dd4bf',
    '#818cf8', '#22d3ee', '#a3e635', '#f59e0b', '#94a3b8',
] as const;

export interface BudgetCategoryEntry {
    category: string;
    amount: number;
    date: string;
    is_expense: boolean;
}

export interface BudgetCategoryOccurrence {
    category: string;
    amount: number;
    occurrence_date: string;
    is_expense: boolean;
}

export interface BudgetCategoryShare {
    /** Stable Recharts dataKey; raw category names never become object paths. */
    key: `cat${number}`;
    categories: string[];
    total: number;
    isOther: boolean;
}

export interface MonthlyCategoryRow {
    monthIndex: number;
    income: number;
    totalExpenses: number;
    [key: string]: number;
}

export interface MonthlyCategorySeries {
    shares: BudgetCategoryShare[];
    rows: MonthlyCategoryRow[];
}

const normalizeCategory = (value: string): string => value.normalize('NFC').trim();

/** Code-unit order is total even for NFC/NFD pairs that localeCompare equates. */
const compareCategory = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** FNV-1a: deterministic fallback for legacy categories absent from settings. */
const hashCategory = (value: string): number => {
    let hash = 2166136261;
    for (const char of normalizeCategory(value)) {
        hash ^= char.charCodeAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
};

/** Neutral reserved for the grouped Other share; never present in either assignable palette. */
export const getOtherCategoryColor = (isDark = false): string =>
    isDark ? '#6b7280' : '#9ca3af';

export type AssignedCategoryColors = Readonly<Record<string, string>>;

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * Assign stable colors from the family's category order, with a deterministic
 * hash fallback for legacy names. Raw strings stay distinct (whitespace and
 * NFC/NFD included); input order never changes the result.
 *
 * Valid, unique manual overrides are reserved first and always win. Automatic
 * colors then probe around them. With no overrides this is byte-for-byte the
 * historical allocation algorithm, including its behavior beyond palette size.
 */
export const buildCategoryColorMap = (
    categories: readonly string[],
    familyCategories: readonly string[],
    isDark = false,
    assignedColors: AssignedCategoryColors = {},
): Map<string, string> => {
    const palette = isDark ? CATEGORY_PALETTE_DARK : CATEGORY_PALETTE_LIGHT;
    const familyRank = new Map(
        familyCategories.map((category, index) => [normalizeCategory(category), index] as const),
    );
    const names = [...new Set(categories)];
    const rank = (name: string): number => familyRank.get(normalizeCategory(name)) ?? Number.MAX_SAFE_INTEGER;
    names.sort((a, b) =>
        rank(a) - rank(b)
        || hashCategory(a) - hashCategory(b)
        || compareCategory(a, b),
    );

    const reserved = new Set([getOtherCategoryColor(false), getOtherCategoryColor(true)]);
    const manual = new Map<string, string>();
    const used = new Set<string>();
    for (const name of names) {
        const value = assignedColors[name];
        if (typeof value !== 'string' || !COLOR_PATTERN.test(value)) continue;
        const color = value.toLowerCase();
        if (reserved.has(color) || used.has(color)) continue;
        manual.set(name, color);
        used.add(color);
    }
    // Only palette occupancy controls the historical probing loop. Manual
    // colors outside the palette must not make it stop early.
    const usedPalette = new Set(palette.filter((color) => used.has(color)));

    const result = new Map<string, string>();
    for (const name of names) {
        const assigned = manual.get(name);
        if (assigned !== undefined) {
            result.set(name, assigned);
            continue;
        }
        const familyIndex = rank(name);
        let index = familyIndex === Number.MAX_SAFE_INTEGER
            ? hashCategory(name) % palette.length
            : familyIndex % palette.length;
        while (used.has(palette[index]) && usedPalette.size < palette.length) {
            index = (index + 1) % palette.length;
        }
        const color = palette[index];
        result.set(name, color);
        used.add(color);
        usedPalette.add(color);
    }
    return result;
};

/**
 * Colors for the shares actually drawn in the annual chart. Family settings and
 * categories grouped into the neutral Other share must not consume the palette:
 * at most five visible expense categories therefore always get distinct colors.
 */
export const buildVisibleCategoryColorMap = (
    shares: readonly BudgetCategoryShare[],
    familyCategories: readonly string[],
    isDark = false,
    assignedColors: AssignedCategoryColors = {},
): Map<string, string> => {
    const visibleNames = shares
        .filter((share) => !share.isOther)
        .flatMap((share) => share.categories);
    return buildCategoryColorMap(visibleNames, familyCategories, isDark, assignedColors);
};

/**
 * Aggregate one-off entries and virtual recurring occurrences exactly like the
 * annual monthly series. Expenses are split into the largest categories plus
 * one neutral "Other" share; income stays a separate monthly value.
 */
export const buildMonthlyCategorySeries = (
    entries: readonly BudgetCategoryEntry[],
    occurrences: readonly BudgetCategoryOccurrence[],
    year: number,
    maxCategories = 5,
): MonthlyCategorySeries => {
    if (!Number.isInteger(year)) return { shares: [], rows: [] };

    const months = Array.from({ length: 12 }, () => ({
        income: 0,
        totalExpenses: 0,
        byCategory: new Map<string, number>(),
    }));
    const annualTotals = new Map<string, number>();

    const add = (category: string, amount: number, date: string, isExpense: boolean) => {
        if (Number(date.slice(0, 4)) !== year || !Number.isFinite(amount)) return;
        const monthIndex = Number(date.slice(5, 7));
        if (!Number.isInteger(monthIndex) || monthIndex < 1 || monthIndex > 12) return;
        const row = months[monthIndex - 1];
        if (isExpense) {
            // The server stores category verbatim. Never trim, normalize or drop
            // a legacy value here: every expense must remain in the monthly total
            // and in exactly one raw-category share (or in Other).
            row.totalExpenses += amount;
            row.byCategory.set(category, (row.byCategory.get(category) ?? 0) + amount);
            annualTotals.set(category, (annualTotals.get(category) ?? 0) + amount);
        } else {
            row.income += amount;
        }
    };

    for (const entry of entries) add(entry.category, entry.amount, entry.date, entry.is_expense);
    for (const occurrence of occurrences) {
        add(occurrence.category, occurrence.amount, occurrence.occurrence_date, occurrence.is_expense);
    }

    const sorted = [...annualTotals.entries()].sort((a, b) =>
        b[1] - a[1] || compareCategory(a[0], b[0]),
    );
    const limit = Math.max(1, Math.floor(maxCategories));
    const largest = sorted.slice(0, limit);
    const remaining = sorted.slice(limit);
    const shares: BudgetCategoryShare[] = largest.map(([category, total], index) => ({
        key: `cat${index}`,
        categories: [category],
        total,
        isOther: false,
    }));
    if (remaining.length > 0) {
        shares.push({
            key: `cat${largest.length}`,
            categories: remaining.map(([category]) => category),
            total: remaining.reduce((sum, [, total]) => sum + total, 0),
            isOther: true,
        });
    }

    const rows = months.map((row, index) => {
        const result: MonthlyCategoryRow = {
            monthIndex: index + 1,
            income: row.income,
            totalExpenses: row.totalExpenses,
        };
        for (const share of shares) {
            result[share.key] = share.categories.reduce(
                (sum, category) => sum + (row.byCategory.get(category) ?? 0),
                0,
            );
        }
        return result;
    });
    return { shares, rows };
};
