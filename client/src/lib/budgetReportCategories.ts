export interface ReportCategoryTotal {
    category: string;
    total: number;
}

export interface ReportCategoryRow {
    categories?: ReportCategoryTotal[];
}

export interface ReportCategorySegment {
    /** Stable Recharts dataKey; raw category names never become object paths. */
    key: `cat${number}`;
    category: string;
}

export type ReportCategoryChartValues = Record<`cat${number}`, number | undefined>;

export interface ReportCategoryStack {
    segments: ReportCategorySegment[];
    /** Values aligned by index with the report rows passed to the builder. */
    rows: ReportCategoryChartValues[];
}

const compareRaw = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Keep raw category identity for colours/filters, but never render a blank label. */
export const reportCategoryLabel = (
    category: string,
    label: (value: string) => string,
    uncategorized: string,
): string => category.trim().length > 0 ? label(category) : uncategorized;

/**
 * Build safe, deterministic stacked-bar series from the additive report API.
 * Family categories come first in settings order; legacy raw names follow in
 * code-unit order. Missing values stay undefined so Recharts draws no segment.
 * Amounts remain signed for the net report and are never recomputed here.
 */
export const buildReportCategoryStack = (
    rows: readonly ReportCategoryRow[],
    familyCategories: readonly string[],
): ReportCategoryStack => {
    const present = new Set(
        rows.flatMap((row) => (row.categories ?? []).map((segment) => segment.category)),
    );
    const family = [...new Set(familyCategories.filter((category) => present.has(category)))];
    const familySet = new Set(family);
    const legacy = [...present].filter((category) => !familySet.has(category)).sort(compareRaw);
    const segments = [...family, ...legacy].map((category, index) => ({
        key: `cat${index}` as const,
        category,
    }));

    const values = rows.map((row) => {
        const totals = new Map((row.categories ?? []).map((segment) => [segment.category, segment.total]));
        const result: ReportCategoryChartValues = {};
        for (const segment of segments) result[segment.key] = totals.get(segment.category);
        return result;
    });
    return { segments, rows: values };
};
