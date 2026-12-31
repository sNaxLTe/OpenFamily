import { describe, expect, it } from 'vitest';
import {
    buildCategoryColorMap,
    buildSharedCategoryColorMap,
    buildMonthlyCategorySeries,
    CATEGORY_PALETTE_LIGHT,
    CATEGORY_CHART_BACKGROUNDS,
    getContrastRatio,
    getOtherCategoryColor,
    type BudgetCategoryEntry,
    type BudgetCategoryOccurrence,
} from './budgetCategoryColors';

const entry = (category: string, amount: number, date: string, isExpense = true): BudgetCategoryEntry => ({
    category, amount, date, is_expense: isExpense,
});
const occurrence = (category: string, amount: number, date: string, isExpense = true): BudgetCategoryOccurrence => ({
    category, amount, occurrence_date: date, is_expense: isExpense,
});

describe('buildCategoryColorMap', () => {
    it('is stable whatever the data order and follows the family category order', () => {
        const family = ['Logement', 'Alimentation', 'Transport'];
        const a = buildCategoryColorMap(['Transport', 'Logement', 'Alimentation'], family);
        const b = buildCategoryColorMap(['Alimentation', 'Transport', 'Logement'], family);
        expect([...a.entries()]).toEqual([...b.entries()]);
        expect(a.get('Logement')).toBe(CATEGORY_PALETTE_LIGHT[0]);
        expect(a.get('Alimentation')).toBe(CATEGORY_PALETTE_LIGHT[1]);
        expect(a.get('Transport')).toBe(CATEGORY_PALETTE_LIGHT[2]);
    });

    it('assigns deterministic fallback colors to legacy and accented names', () => {
        const categories = ['Food, Drinks', 'Santé', 'A.B', 'Legacy'];
        const a = buildCategoryColorMap(categories, []);
        const b = buildCategoryColorMap([...categories].reverse(), []);
        expect([...a.entries()]).toEqual([...b.entries()]);
        expect(a.get('Food, Drinks')).toBeTruthy();
        expect(a.get('Santé')).toBeTruthy();
    });

    it('avoids collisions inside the palette and has a dark-theme variant', () => {
        const categories = Array.from({ length: 10 }, (_, index) => `Category ${index}`);
        const colors = buildCategoryColorMap(categories, categories);
        expect(new Set(colors.values()).size).toBe(CATEGORY_PALETTE_LIGHT.length);
        const dark = buildCategoryColorMap(categories, categories, true);
        expect(dark.get('Category 0')).not.toBe(colors.get('Category 0'));
        expect(getOtherCategoryColor(false)).not.toBe(getOtherCategoryColor(true));
    });

});

describe('manual Budget category colors', () => {
    const family = ['Logement', 'Alimentation', 'Transport', 'Santé'];

    it('keeps the no-override result identical and lets valid manual colors win', () => {
        expect(buildCategoryColorMap(family, family)).toEqual(buildCategoryColorMap(family, family, false, {}));
        expect(buildSharedCategoryColorMap(family, family)).toEqual(
            buildSharedCategoryColorMap(family, family, false, {}),
        );
        const colors = buildSharedCategoryColorMap(family, family, false, { Logement: '#FF0000' });
        expect(colors.get('Logement')).toBe('#ff0000');
        expect(colors.get('Alimentation')).toBe(CATEGORY_PALETTE_LIGHT[1]);
        expect(colors.get('Transport')).toBe(CATEGORY_PALETTE_LIGHT[2]);
    });

    it('reserves manual palette colors before probing automatic fallback colors', () => {
        const colors = buildCategoryColorMap(family, family, false, {
            Logement: CATEGORY_PALETTE_LIGHT[1],
        });
        expect(colors.get('Logement')).toBe(CATEGORY_PALETTE_LIGHT[1]);
        expect(colors.get('Alimentation')).toBe(CATEGORY_PALETTE_LIGHT[2]);
        expect(colors.get('Transport')).toBe(CATEGORY_PALETTE_LIGHT[3]);
        expect(new Set(colors.values()).size).toBe(family.length);
    });

    it('ignores invalid, reserved and duplicate stored values defensively', () => {
        const colors = buildCategoryColorMap(family, family, false, {
            Logement: '#ff0000',
            Alimentation: '#FF0000',
            Transport: '#9ca3af',
            Santé: 'red',
        });
        expect(colors.get('Logement')).toBe('#ff0000');
        expect(colors.get('Alimentation')).toBe(CATEGORY_PALETTE_LIGHT[1]);
        expect(colors.get('Transport')).toBe(CATEGORY_PALETTE_LIGHT[2]);
        expect(colors.get('Santé')).toBe(CATEGORY_PALETTE_LIGHT[3]);
        expect(new Set(colors.values()).size).toBe(family.length);
    });

    it('does not let a manual color outside the palette change other automatic assignments', () => {
        const automatic = buildCategoryColorMap(family, family);
        const withManual = buildCategoryColorMap(family, family, false, { Logement: '#ff0000' });
        expect(withManual.get('Logement')).toBe('#ff0000');
        for (const name of family.slice(1)) expect(withManual.get(name)).toBe(automatic.get(name));
    });

    it('keeps family colors identical across views with different visible subsets', () => {
        const assigned = { Logement: '#ff0000', Legacy: CATEGORY_PALETTE_LIGHT[1] };
        const viewA = buildSharedCategoryColorMap(family, ['Legacy A'], false, assigned);
        const viewB = buildSharedCategoryColorMap(family, ['Legacy B'], false, assigned);
        for (const name of family) expect(viewA.get(name)).toBe(viewB.get(name));
        expect(viewA.get('Logement')).toBe('#ff0000');
        expect(viewA.get('Legacy')).toBe(CATEGORY_PALETTE_LIGHT[1]);
        expect(viewB.get('Legacy')).toBe(CATEGORY_PALETTE_LIGHT[1]);
    });
});

describe('buildMonthlyCategorySeries', () => {
    it('combines one-off and recurring rows without losing income or expenses', () => {
        const result = buildMonthlyCategorySeries([
            entry('Alimentation', 30, '2026-01-05'),
            entry('Salaire', 1000, '2026-01-31', false),
            entry('Alimentation', 20, '2026-02-05'),
            entry('Hors année', 999, '2025-12-31'),
        ], [
            occurrence('Alimentation', 10, '2026-01-15'),
            occurrence('Logement', 200, '2026-01-01'),
            occurrence('Salaire', 500, '2026-02-28', false),
        ], 2026);

        const january = result.rows[0];
        expect(january.totalExpenses).toBe(240);
        expect(january.income).toBe(1000);
        expect(january[result.shares.find((share) => share.categories[0] === 'Logement')!.key]).toBe(200);
        expect(january[result.shares.find((share) => share.categories[0] === 'Alimentation')!.key]).toBe(40);
        expect(result.rows[1].totalExpenses).toBe(20);
        expect(result.rows[1].income).toBe(500);
        expect(result.shares.reduce((sum, share) => sum + share.total, 0)).toBe(260);
    });

    it('groups categories beyond the limit into one explicit Other share', () => {
        const result = buildMonthlyCategorySeries([
            entry('A', 100, '2026-03-01'),
            entry('B', 80, '2026-03-02'),
            entry('C', 60, '2026-03-03'),
            entry('D', 40, '2026-03-04'),
        ], [], 2026, 2);

        expect(result.shares).toHaveLength(3);
        expect(result.shares[2]).toEqual({
            key: 'cat2', categories: ['C', 'D'], total: 100, isOther: true,
        });
        expect(result.rows[2].cat0).toBe(100);
        expect(result.rows[2].cat1).toBe(80);
        expect(result.rows[2].cat2).toBe(100);
        expect(result.rows[2].totalExpenses).toBe(280);
    });

    it('matches the monthly-series totals at the cent', () => {
        const entries = [
            entry('A', 10.25, '2026-04-01'),
            entry('B', 20.5, '2026-04-02'),
            entry('Income', 100, '2026-04-03', false),
        ];
        const recurring = [occurrence('A', 5.25, '2026-04-15')];
        const result = buildMonthlyCategorySeries(entries, recurring, 2026);
        const april = result.rows[3];
        expect(april.totalExpenses).toBeCloseTo(36, 2);
        expect(april.income).toBeCloseTo(100, 2);
        expect(april.cat0 + april.cat1).toBeCloseTo(april.totalExpenses, 2);
        expect(result.shares.reduce((sum, share) => sum + share.total, 0)).toBeCloseTo(36, 2);
    });

    it('keeps commas, dots and accents intact in category keys', () => {
        const result = buildMonthlyCategorySeries([
            entry('Food, Drinks', 12, '2026-05-01'),
            entry('Santé.B', 8, '2026-05-02'),
        ], [], 2026);
        expect(result.shares.map((share) => share.categories[0])).toEqual(['Food, Drinks', 'Santé.B']);
        expect(result.rows[4].cat0).toBe(12);
        expect(result.rows[4].cat1).toBe(8);
    });

    it('returns twelve empty months and no shares for an empty year', () => {
        const result = buildMonthlyCategorySeries([], [], 2026);
        expect(result.shares).toEqual([]);
        expect(result.rows).toHaveLength(12);
        expect(result.rows.every((row) => row.income === 0 && row.totalExpenses === 0)).toBe(true);
    });
});

describe('shared cross-view color stability', () => {
    const family = ['Logement', 'Alimentation', 'Transport', 'Santé'];
    const viewColors = (additional: string[], assigned: Record<string, string> = {}) =>
        buildSharedCategoryColorMap(family, additional, false, assigned);

    it('does not let raw whitespace or NFC/NFD variants shift family colors', () => {
        const nfd = 'Sante\u0301';
        const clean = viewColors([]);
        const withVariants = viewColors([' Logement', nfd]);
        for (const category of family) {
            expect(withVariants.get(category)).toBe(clean.get(category));
        }
        expect(withVariants.get(' Logement')).toBe(viewColors([' Logement']).get(' Logement'));
        expect(withVariants.get(nfd)).toBe(viewColors([nfd]).get(nfd));
    });

    it('does not let co-occurring legacy names change a legacy color', () => {
        const alone = viewColors(['Legacy0']);
        const together = viewColors(['Legacy0', 'Legacy15']);
        expect(together.get('Legacy0')).toBe(alone.get('Legacy0'));
    });

    it('keeps converging legacy names distinct inside one view', () => {
        const colors = viewColors(['Legacy0', 'Legacy15', 'Cand6']);
        const values = ['Legacy0', 'Legacy15', 'Cand6'].map((name) => colors.get(name));
        expect(new Set(values).size).toBe(values.length);
    });

    it('does not collapse legacy names onto family colors when the palette is full', () => {
        const fullFamily = [
            'Logement', 'Alimentation', 'Transport', 'Santé', 'Loisirs',
            'Abonnements', 'Assurance', 'Enfants', 'Maison', 'Autre',
        ];
        const colors = buildSharedCategoryColorMap(fullFamily, ['Food, Drinks', ' Courses']);
        expect(colors.get('Food, Drinks')).not.toBe(colors.get('Logement'));
        expect(colors.get(' Courses')).not.toBe(colors.get('Alimentation'));
        expect(colors.get('Food, Drinks')).not.toBe(colors.get(' Courses'));
    });

    it('keeps a representative legacy corpus distinct and stable in both themes', () => {
        const names = [
            ...Array.from({ length: 32 }, (_, index) => `Legacy ${index}`),
            'Legacy0', 'Legacy15', 'Cand6', ' Courses', 'Courses',
            'Santé', 'Sante\u0301', 'Food, Drinks',
        ];
        for (const isDark of [false, true]) {
            const together = buildSharedCategoryColorMap(family, names, isDark);
            const values = names.map((name) => together.get(name));
            const collisions = names.flatMap((name, index) => {
                const previous = names.findIndex((_, other) => other < index && values[other] === values[index]);
                return previous >= 0 ? [{ name, previous: names[previous], color: values[index], isDark }] : [];
            });
            expect(collisions).toEqual([]);
            const familyColors = new Set(family.map((name) => together.get(name)));
            const background = isDark ? CATEGORY_CHART_BACKGROUNDS.dark : CATEGORY_CHART_BACKGROUNDS.light;
            for (const name of names) {
                const color = together.get(name)!;
                expect(color).toBe(buildSharedCategoryColorMap(family, [name], isDark).get(name));
                if (!family.includes(name)) {
                    expect(familyColors.has(color)).toBe(false);
                    expect(getContrastRatio(color, background)).toBeGreaterThanOrEqual(3);
                }
            }
        }
    });

    it('keeps at least 3:1 contrast across a 360-name hue sample in both themes', () => {
        const names = Array.from({ length: 360 }, (_, index) => `Hue ${index}`);
        for (const isDark of [false, true]) {
            const colors = buildSharedCategoryColorMap([], names, isDark);
            const background = isDark ? CATEGORY_CHART_BACKGROUNDS.dark : CATEGORY_CHART_BACKGROUNDS.light;
            for (const name of names) {
                expect(getContrastRatio(colors.get(name)!, background)).toBeGreaterThanOrEqual(3);
            }
        }
    });
});

describe('raw legacy category contract', () => {
    it('keeps whitespace and NFC/NFD color keys distinct and order-independent', () => {
        const nfc = 'Santé';
        const nfd = 'Sante\u0301';
        const categories = [' Courses', 'Courses', ' ', nfc, nfd];
        const a = buildCategoryColorMap(categories, []);
        const b = buildCategoryColorMap([...categories].reverse(), []);
        expect([...a.entries()]).toEqual([...b.entries()]);
        expect([...a.keys()].sort()).toEqual([...categories].sort());
        expect(new Set(a.values()).size).toBe(categories.length);
    });

    it('includes every raw expense in monthly totals, top shares and Other', () => {
        const nfc = 'Santé';
        const nfd = 'Sante\u0301';
        const result = buildMonthlyCategorySeries([
            entry(' Courses', 10, '2026-01-01'),
            entry('Courses', 20, '2026-01-02'),
            entry(' ', 30, '2026-01-03'),
            entry(nfc, 40, '2026-01-04'),
            entry(nfd, 50, '2026-01-05'),
            entry('', 60, '2026-01-06'),
        ], [], 2026, 3);

        expect(result.rows[0].totalExpenses).toBe(210);
        expect(result.shares.reduce((sum, share) => sum + share.total, 0)).toBe(210);
        expect(result.shares.flatMap((share) => share.categories)).toEqual(
            expect.arrayContaining([' Courses', 'Courses', ' ', nfc, nfd, ''])
        );
        expect(result.shares).toHaveLength(4);
        expect(result.shares[3]).toMatchObject({
            isOther: true,
            categories: [' ', 'Courses', ' Courses'],
            total: 60,
        });
        expect(result.shares.reduce((sum, share) => sum + (result.rows[0][share.key] ?? 0), 0)).toBe(210);
    });

    it('breaks top-five ties by raw code units, never by input order', () => {
        const categories = ['F', 'E', 'D', 'C', 'B', 'A', 'G'];
        const entries = categories.map((category) => entry(category, 10, '2026-02-01'));
        const result = buildMonthlyCategorySeries(entries, [], 2026, 5);
        const reversed = buildMonthlyCategorySeries([...entries].reverse(), [], 2026, 5);
        expect(reversed).toEqual(result);
        expect(result.shares.slice(0, 5).map((share) => share.categories[0])).toEqual(['A', 'B', 'C', 'D', 'E']);
        expect(result.shares[5]).toMatchObject({ isOther: true, categories: ['F', 'G'], total: 20 });
    });
});
