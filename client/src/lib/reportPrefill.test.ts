import { describe, expect, it } from 'vitest';
import {
    monthBounds,
    yearBounds,
    buildMonthPrefill,
    buildCategoryPrefill,
    buildCategoriesPrefill,
    appendExactCategoryParams,
} from './reportPrefill';

// Run from the repo root: npx vitest run client/src/lib/reportPrefill.test.ts

describe('monthBounds', () => {
    it('January runs from the 1st to the 31st', () => {
        expect(monthBounds(2026, 1)).toEqual({ start: '2026-01-01', end: '2026-01-31' });
    });

    it('February has 29 days in a leap year (2024)', () => {
        expect(monthBounds(2024, 2)).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    });

    it('February has 28 days in a non-leap year (2025)', () => {
        expect(monthBounds(2025, 2)).toEqual({ start: '2025-02-01', end: '2025-02-28' });
    });

    it('applies the century leap rule (2000 leap, 1900 not)', () => {
        expect(monthBounds(2000, 2)?.end).toBe('2000-02-29');
        expect(monthBounds(1900, 2)?.end).toBe('1900-02-28');
    });

    it('handles 30-day months (April) and 31-day months (December)', () => {
        expect(monthBounds(2026, 4)?.end).toBe('2026-04-30');
        expect(monthBounds(2026, 12)).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    });

    it('rejects invalid months and years', () => {
        expect(monthBounds(2026, 0)).toBeNull();
        expect(monthBounds(2026, 13)).toBeNull();
        expect(monthBounds(2026, 1.5)).toBeNull();
        expect(monthBounds(999, 5)).toBeNull();
        expect(monthBounds(NaN, 5)).toBeNull();
    });
});

describe('yearBounds', () => {
    it('covers the whole calendar year', () => {
        expect(yearBounds(2026)).toEqual({ start: '2026-01-01', end: '2026-12-31' });
    });

    it('rejects an invalid year', () => {
        expect(yearBounds(999)).toBeNull();
        expect(yearBounds(10000)).toBeNull();
        expect(yearBounds(NaN)).toBeNull();
    });
});

describe('buildMonthPrefill', () => {
    it('builds a custom month range, split by month, expenses', () => {
        expect(buildMonthPrefill(2026, 3)).toEqual({
            preset: 'custom',
            startDate: '2026-03-01',
            endDate: '2026-03-31',
            type: 'expenses',
            split: 'month',
            categories: [],
        });
    });

    it('supports a viewed year different from the current one (explicit dates)', () => {
        const p = buildMonthPrefill(2023, 7);
        expect(p?.startDate).toBe('2023-07-01');
        expect(p?.endDate).toBe('2023-07-31');
        expect(p?.preset).toBe('custom');
    });

    it('returns null for an invalid month', () => {
        expect(buildMonthPrefill(2026, 13)).toBeNull();
        expect(buildMonthPrefill(2026, 0)).toBeNull();
    });
});

describe('buildCategoryPrefill', () => {
    it('builds a custom viewed-year range, split by category, that one category', () => {
        expect(buildCategoryPrefill(2026, 'Alimentation')).toEqual({
            preset: 'custom',
            startDate: '2026-01-01',
            endDate: '2026-12-31',
            type: 'expenses',
            split: 'category',
            categories: ['Alimentation'],
        });
    });

    it('keeps a category name containing a comma as a single intact entry', () => {
        const p = buildCategoryPrefill(2026, 'Food, Drinks');
        expect(p?.categories).toEqual(['Food, Drinks']);
        expect(p?.categories).toHaveLength(1);
    });

    it('preserves empty and whitespace-only legacy values exactly', () => {
        expect(buildCategoryPrefill(2026, '')?.categories).toEqual(['']);
        expect(buildCategoryPrefill(2026, '   ')?.categories).toEqual(['   ']);
        expect(buildCategoryPrefill(2026, ' Courses')?.categories).toEqual([' Courses']);
    });
});

describe('buildCategoriesPrefill', () => {
    it('keeps every raw category in the Other group as an exact filter entry', () => {
        expect(buildCategoriesPrefill(2026, ['C', 'D', 'C', '  '])).toEqual({
            preset: 'custom',
            startDate: '2026-01-01',
            endDate: '2026-12-31',
            type: 'expenses',
            split: 'category',
            categories: ['C', 'D', '  '],
        });
    });

    it('keeps NFC and NFD variants distinct and returns null only for no input', () => {
        const nfc = 'Santé';
        const nfd = 'Sante\u0301';
        expect(buildCategoriesPrefill(2026, [nfc, nfd])?.categories).toEqual([nfc, nfd]);
        expect(buildCategoriesPrefill(2026, [])).toBeNull();
    });
});

describe('appendExactCategoryParams', () => {
    it('uses repeated singular params without comma-joining or normalizing names', () => {
        const params = new URLSearchParams();
        const nfc = 'Santé';
        const nfd = 'Sante\u0301';
        const categories = ['Food, Drinks', 'Alimentation', ' Courses', ' ', '', nfc, nfd];
        appendExactCategoryParams(params, categories);
        expect(params.getAll('category')).toEqual(categories);
        expect(params.has('categories')).toBe(false);
    });
});
