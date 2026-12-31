import { describe, expect, it } from 'vitest';
import { buildReportCategoryStack, reportCategoryLabel } from './budgetReportCategories';

describe('buildReportCategoryStack', () => {
    it('uses safe keys, family-first order and undefined for missing segments', () => {
        const rows = [
            {
                categories: [
                    { category: 'Legacy', total: 5 },
                    { category: 'Transport', total: 50 },
                    { category: 'Logement', total: 200 },
                ],
            },
            {
                categories: [
                    { category: 'Alimentation', total: 100 },
                    { category: 'Logement', total: 25 },
                ],
            },
        ];
        const result = buildReportCategoryStack(rows, ['Logement', 'Alimentation', 'Transport']);
        expect(result.segments).toEqual([
            { key: 'cat0', category: 'Logement' },
            { key: 'cat1', category: 'Alimentation' },
            { key: 'cat2', category: 'Transport' },
            { key: 'cat3', category: 'Legacy' },
        ]);
        expect(result.rows).toEqual([
            { cat0: 200, cat1: undefined, cat2: 50, cat3: 5 },
            { cat0: 25, cat1: 100, cat2: undefined, cat3: undefined },
        ]);
    });

    it('keeps segment order stable when report rows are reordered', () => {
        const rows = [
            { categories: [{ category: 'B', total: 2 }] },
            { categories: [{ category: 'A', total: 1 }] },
        ];
        const forward = buildReportCategoryStack(rows, []);
        const reverse = buildReportCategoryStack([...rows].reverse(), []);
        expect(reverse.segments).toEqual(forward.segments);
        expect(reverse.rows).toEqual([...forward.rows].reverse());
    });

    it('preserves raw category names and signed net values exactly', () => {
        const nfc = 'Santé';
        const nfd = 'Sante\u0301';
        const result = buildReportCategoryStack([{
            categories: [
                { category: 'Food, Drinks', total: -40 },
                { category: ' Courses', total: 7 },
                { category: nfc, total: -11 },
                { category: nfd, total: 13 },
            ],
        }], []);
        expect(result.segments.map((segment) => segment.category)).toEqual([
            ' Courses', 'Food, Drinks', nfd, nfc,
        ]);
        expect(result.rows[0]).toEqual({
            cat0: 7,
            cat1: -40,
            cat2: 13,
            cat3: -11,
        });
        expect(new Set(result.segments.map((segment) => segment.category)).size).toBe(4);
    });

    it('supports empty months and older servers without the additive field', () => {
        expect(buildReportCategoryStack([{ categories: [] }, {}, { categories: [] }], ['Logement']))
            .toEqual({ segments: [], rows: [{}, {}, {}] });
    });
});

describe('reportCategoryLabel', () => {
    it('uses an explicit fallback for empty and whitespace-only legacy categories', () => {
        const label = (value: string) => `cat:${value}`;
        expect(reportCategoryLabel('', label, 'Sans catégorie')).toBe('Sans catégorie');
        expect(reportCategoryLabel('   ', label, 'Sans catégorie')).toBe('Sans catégorie');
    });

    it('preserves every non-blank raw label exactly, including spaces and Unicode', () => {
        const label = (value: string) => `cat:${value}`;
        expect(reportCategoryLabel(' Courses', label, 'Sans catégorie')).toBe('cat: Courses');
        expect(reportCategoryLabel('Sante\u0301', label, 'Sans catégorie')).toBe('cat:Sante\u0301');
    });
});
