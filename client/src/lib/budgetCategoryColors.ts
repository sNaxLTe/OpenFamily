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

/** Code-unit order is total even for NFC/NFD pairs that localeCompare equates. */
const compareCategory = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** FNV-1a over raw code units: whitespace and NFC/NFD variants stay distinct. */
const hashCategory = (value: string): number => {
    let hash = 2166136261;
    for (const char of value) {
        hash ^= char.charCodeAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
};

/** Low-bias avalanche used only to distribute legacy hues across the full wheel. */
const mixColorHash = (value: number): number => {
    let hash = value;
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x7feb352d);
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x846ca68b);
    hash ^= hash >>> 16;
    return hash >>> 0;
};

const hslToHex = (hue: number, saturation: number, lightness: number): string => {
    const h = ((hue % 360) + 360) % 360;
    const s = saturation / 100;
    const l = lightness / 100;
    const chroma = (1 - Math.abs(2 * l - 1)) * s;
    const segment = h / 60;
    const x = chroma * (1 - Math.abs((segment % 2) - 1));
    let rgb: number[];
    if (segment < 1) rgb = [chroma, x, 0];
    else if (segment < 2) rgb = [x, chroma, 0];
    else if (segment < 3) rgb = [0, chroma, x];
    else if (segment < 4) rgb = [0, x, chroma];
    else if (segment < 5) rgb = [x, 0, chroma];
    else rgb = [chroma, 0, x];
    const match = l - chroma / 2;
    return `#${rgb.map((channel) => Math.max(0, Math.min(255, Math.round((channel + match) * 255)))
        .toString(16).padStart(2, '0')).join('')}`;
};

export const CATEGORY_CHART_BACKGROUNDS = {
    light: '#fcfaf5',
    dark: '#18181a',
} as const;

const relativeLuminance = (hex: string): number => {
    const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
    const [red, green, blue] = channels.map((channel) =>
        channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

/** WCAG contrast ratio between two #rrggbb colors (1:1 to 21:1). */
export const getContrastRatio = (a: string, b: string): number => {
    const first = relativeLuminance(a);
    const second = relativeLuminance(b);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};

const legacyHslWithContrast = (
    hue: number,
    saturation: number,
    initialLightness: number,
    isDark: boolean,
): string => {
    const background = isDark ? CATEGORY_CHART_BACKGROUNDS.dark : CATEGORY_CHART_BACKGROUNDS.light;
    let lightness = initialLightness;
    let color = hslToHex(hue, saturation, lightness);
    // HSL lightness is not perceptual luminance: yellow/green need a larger
    // adjustment than blue/red. Move toward black on light cards, white on dark.
    for (let attempt = 0; getContrastRatio(color, background) < 3 && attempt < 60; attempt += 1) {
        const next = isDark ? lightness + 1 : lightness - 1;
        if (next < 18 || next > 90) break;
        lightness = next;
        color = hslToHex(hue, saturation, lightness);
    }
    return color;
};

/**
 * Legacy names need a wider color space than the 10 assignable family colors.
 * The hue is deterministic from the raw name; only the fixed family/manual base
 * is probed, never other view-specific names. Lightness is adjusted per hue to
 * preserve at least 3:1 non-text contrast on the actual chart card background.
 */
const legacyCategoryColor = (name: string, isDark: boolean, reserved: ReadonlySet<string>): string => {
    const mixed = mixColorHash(hashCategory(name));
    const variant = mixColorHash(mixed ^ 0x9e3779b9);
    const saturation = (isDark ? 60 : 55) + (variant % 11);
    const lightness = (isDark ? 58 : 36) + ((variant >>> 8) % 15);
    let hue = (mixed / 0x100000000) * 360;
    let color = legacyHslWithContrast(hue, saturation, lightness, isDark);
    for (let attempt = 0; reserved.has(color) && attempt < 24; attempt += 1) {
        hue = (hue + 137.50776405003785) % 360; // golden angle
        color = legacyHslWithContrast(hue, saturation, lightness, isDark);
    }
    return color;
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
 * colors then probe around them in family order, with a raw-hash fallback for
 * legacy names and deterministic behavior beyond palette size.
 */
export const buildCategoryColorMap = (
    categories: readonly string[],
    familyCategories: readonly string[],
    isDark = false,
    assignedColors: AssignedCategoryColors = {},
): Map<string, string> => {
    const palette = isDark ? CATEGORY_PALETTE_DARK : CATEGORY_PALETTE_LIGHT;
    const familyRank = new Map(
        familyCategories.map((category, index) => [category, index] as const),
    );
    const names = [...new Set(categories)];
    // Family identity is the exact raw string. Normalizing here would let a
    // legacy ' Logement' or NFD variant steal its family category's rank.
    const rank = (name: string): number => familyRank.get(name) ?? Number.MAX_SAFE_INTEGER;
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
 * Shared cross-view mapping. Base colors depend only on family settings and
 * stored manual overrides. Each additional raw name then uses a deterministic
 * HSL color outside the 10-color family palette, probing only that FIXED base.
 * Views containing different subsets therefore cannot change one another's
 * colors, and legacy names no longer converge through a 10-slot open-addressing
 * probe. Hash collisions remain theoretically possible; raw labels stay visible
 * and a manual override can disambiguate. Reserving each additional name would
 * reintroduce the view-dependence this function exists to prevent.
 */
export const buildSharedCategoryColorMap = (
    familyCategories: readonly string[],
    additionalCategories: readonly string[],
    isDark = false,
    assignedColors: AssignedCategoryColors = {},
): Map<string, string> => {
    const stableNames = [...new Set([...familyCategories, ...Object.keys(assignedColors)])];
    const result = buildCategoryColorMap(stableNames, familyCategories, isDark, assignedColors);
    const reserved = new Set(result.values());

    for (const name of new Set(additionalCategories)) {
        if (result.has(name)) continue;
        result.set(name, legacyCategoryColor(name, isDark, reserved));
        // Intentionally do not add this color to `reserved`: another view may
        // not contain this raw name, so its presence must not alter that view.
    }
    return result;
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
