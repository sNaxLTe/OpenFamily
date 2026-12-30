import { describe, expect, it } from 'vitest';
import type { MealType } from '@openfamily/shared';
import {
    buildMealGeneratorPools,
    computeMealGeneratorSeed,
    mealGeneratorDays,
    MealGeneratorError,
    parseMealGeneratorTypes,
    planMealGeneration,
    rankMealGeneratorPool,
    type MealGeneratorRecipe,
} from '../src/lib/mealGenerator';

const recipe = (
    id: string,
    category = 'Plat',
    tags: string[] = [],
    updated_at = '2026-12-01T10:00:00.000Z',
): MealGeneratorRecipe => ({ id, category, tags, updated_at });

const recipes = (count: number, category = 'Plat'): MealGeneratorRecipe[] =>
    Array.from({ length: count }, (_, index) => recipe(`r${index + 1}`, category));

const types = (value: unknown): MealType[] => {
    const parsed = parseMealGeneratorTypes(value);
    if (!parsed) throw new Error('Invalid test meal types');
    return parsed;
};

describe('meal generator input and calendar', () => {
    it('validates types, rejects duplicates and uses canonical order', () => {
        expect(parseMealGeneratorTypes(['Dîner', 'Déjeuner'])).toEqual(['Déjeuner', 'Dîner']);
        expect(parseMealGeneratorTypes([])).toBeNull();
        expect(parseMealGeneratorTypes(['Déjeuner', 'Déjeuner'])).toBeNull();
        expect(parseMealGeneratorTypes(['Déjeuner', 'Unknown'])).toBeNull();
        expect(parseMealGeneratorTypes('Déjeuner')).toBeNull();
        expect(parseMealGeneratorTypes(['Dessert'])).toEqual(['Dessert']);
    });

    it('builds seven naive days across leap day and month boundaries', () => {
        expect(mealGeneratorDays('2028-02-26')).toEqual([
            '2028-02-26', '2028-02-27', '2028-02-28', '2028-02-29',
            '2028-03-01', '2028-03-02', '2028-03-03',
        ]);
        expect(mealGeneratorDays('9999-12-25')[6]).toBe('9999-12-31');
        expect(() => mealGeneratorDays('0099-01-01')).toThrow(RangeError);
        expect(() => mealGeneratorDays('9999-12-26')).toThrow(RangeError);
    });
});

describe('meal generator pools', () => {
    it('maps effective categories and shares the lunch/dinner pool', () => {
        const library = [
            recipe('breakfast', 'Petit-déjeuner'),
            recipe('lunch', 'Déjeuner'),
            recipe('dinner', 'Dîner'),
            recipe('main', 'Plat'),
            recipe('starter', 'Entrée'),
            recipe('snack', 'Snack'),
            recipe('gouter', 'Goûter'),
            recipe('dessert', 'Dessert'),
            recipe('other', 'Autre'),
        ];
        const pools = buildMealGeneratorPools(library, [
            'Petit-déjeuner', 'Déjeuner', 'Dîner', 'Plat', 'Entrée', 'Snack', 'Goûter', 'Dessert',
        ], types(['Petit-déjeuner', 'Déjeuner', 'Dîner', 'Snack', 'Dessert']));
        const byType = new Map(pools.map((pool) => [pool.mealType, pool]));

        expect(byType.get('Petit-déjeuner')?.recipes.map((r) => r.id)).toEqual(['breakfast']);
        expect(byType.get('Déjeuner')?.recipes.map((r) => r.id)).toEqual(['dinner', 'lunch', 'main', 'starter']);
        expect(byType.get('Dîner')?.recipes.map((r) => r.id)).toEqual(['dinner', 'lunch', 'main', 'starter']);
        expect(byType.get('Snack')?.recipes.map((r) => r.id)).toEqual(['gouter', 'snack']);
        expect(byType.get('Dessert')?.recipes.map((r) => r.id)).toEqual(['dessert']);
        expect(pools.every((pool) => pool.source === 'categories')).toBe(true);
    });

    it('filters aliases by effective categories and falls back to normalized M2 tags only when empty', () => {
        const library = [
            recipe('category', 'Dessert'),
            recipe('tag-accent', 'Autre', ['Pâtisserie']),
            recipe('tag-plain', 'Autre', ['DESSERT']),
        ];
        const fallback = buildMealGeneratorPools(library, ['Plat'], ['Dessert'])[0];
        expect(fallback.source).toBe('tags');
        expect(fallback.recipes.map((r) => r.id)).toEqual(['tag-accent', 'tag-plain']);

        const category = buildMealGeneratorPools(library, ['Dessert'], ['Dessert'])[0];
        expect(category.source).toBe('categories');
        expect(category.recipes.map((r) => r.id)).toEqual(['category']);

        const folded = buildMealGeneratorPools([recipe('folded', 'dessert')], ['Dessert'], ['Dessert'])[0];
        expect(folded.recipes.map((r) => r.id)).toEqual(['folded']);
    });
});

describe('meal generator deterministic seed and ranking', () => {
    it('is stable across request order and changes only when a selected pool changes', () => {
        const library = recipes(8);
        const selectedTypes = types(['Déjeuner', 'Dîner']);
        const pools = buildMealGeneratorPools(library, ['Plat'], selectedTypes);
        const seed = computeMealGeneratorSeed('2026-12-07', selectedTypes, pools);

        expect(computeMealGeneratorSeed('2026-12-07', [...selectedTypes].reverse(), pools)).toBe(seed);
        expect(computeMealGeneratorSeed('2026-12-07', selectedTypes, pools)).toBe(seed);

        const withUnrelated = buildMealGeneratorPools([...library, recipe('other', 'Autre')], ['Plat'], selectedTypes);
        expect(computeMealGeneratorSeed('2026-12-07', selectedTypes, withUnrelated)).toBe(seed);

        const changedLibrary = library.map((item, index) => index === 0
            ? { ...item, updated_at: '2026-12-02T10:00:00.000Z' }
            : item);
        const changedPools = buildMealGeneratorPools(changedLibrary, ['Plat'], selectedTypes);
        expect(computeMealGeneratorSeed('2026-12-07', selectedTypes, changedPools)).not.toBe(seed);
        expect(computeMealGeneratorSeed('2026-12-14', selectedTypes, pools)).not.toBe(seed);
    });

    it('ranks by hash with a stable id tie-break and no randomness', () => {
        const library = recipes(10);
        const first = rankMealGeneratorPool('seed', 'Déjeuner', library);
        const second = rankMealGeneratorPool('seed', 'Déjeuner', [...library].reverse());
        expect(first.map((r) => r.id)).toEqual(second.map((r) => r.id));
        expect(new Set(first.map((r) => r.id)).size).toBe(10);
    });
});

describe('meal generator planning rules', () => {
    it('replaces seven distinct recipes per selected type and is deterministic', () => {
        const library = recipes(7);
        const selectedTypes = types(['Déjeuner', 'Dîner']);
        const pools = buildMealGeneratorPools(library, ['Plat'], selectedTypes);
        const input = { week: '2026-12-07', types: selectedTypes, replace: true, pools, existing: [] };

        const first = planMealGeneration(input);
        const second = planMealGeneration(input);
        expect(second).toEqual(first);
        expect(first.assignments).toHaveLength(14);
        expect(first.unfilled).toEqual([]);
        for (const mealType of selectedTypes) {
            const assigned = first.assignments.filter((item) => item.meal_type === mealType);
            expect(assigned.map((item) => item.date)).toEqual(mealGeneratorDays('2026-12-07'));
            expect(new Set(assigned.map((item) => item.recipe_id)).size).toBe(7);
        }
    });

    it('refuses a replace with fewer than seven recipes before writing', () => {
        const selectedTypes = types(['Déjeuner']);
        const pools = buildMealGeneratorPools(recipes(6), ['Plat'], selectedTypes);
        expect(() => planMealGeneration({
            week: '2026-12-07', types: selectedTypes, replace: true, pools, existing: [],
        })).toThrowError(MealGeneratorError);
        try {
            planMealGeneration({ week: '2026-12-07', types: selectedTypes, replace: true, pools, existing: [] });
        } catch (error) {
            expect(error).toMatchObject({ code: 'pool_too_small', mealType: 'Déjeuner', available: 6, required: 7 });
        }
    });

    it('keeps every existing row in non-replace mode and does not reuse its recipe', () => {
        const library = recipes(7);
        const selectedTypes = types(['Déjeuner']);
        const pools = buildMealGeneratorPools(library, ['Plat'], selectedTypes);
        const existing = [
            { date: '2026-12-07', meal_type: 'Déjeuner', recipe_id: 'r1' },
            // A notes-only/custom row still occupies its cell.
            { date: '2026-12-08', meal_type: 'Déjeuner', recipe_id: null },
        ];
        const plan = planMealGeneration({
            week: '2026-12-07', types: selectedTypes, replace: false, pools, existing,
        });

        expect(plan.assignments).toHaveLength(5);
        expect(plan.assignments.map((item) => item.date)).toEqual(mealGeneratorDays('2026-12-07').slice(2));
        expect(plan.assignments.some((item) => item.recipe_id === 'r1')).toBe(false);
        expect(plan.unfilled).toEqual([]);

        const after = [...existing, ...plan.assignments.map((item) => ({
            date: item.date, meal_type: item.meal_type, recipe_id: item.recipe_id,
        }))];
        const repeated = planMealGeneration({
            week: '2026-12-07', types: selectedTypes, replace: false, pools, existing: after,
        });
        expect(repeated.assignments).toEqual([]);
        expect(repeated.unfilled).toEqual([]);
    });

    it('reports a partial fill and keeps the same unfilled cells on regeneration', () => {
        const selectedTypes = types(['Déjeuner']);
        const pools = buildMealGeneratorPools(recipes(3), ['Plat'], selectedTypes);
        const first = planMealGeneration({
            week: '2026-12-07', types: selectedTypes, replace: false, pools, existing: [],
        });
        expect(first.assignments).toHaveLength(3);
        expect(first.unfilled).toHaveLength(4);

        const existing = first.assignments.map((item) => ({
            date: item.date, meal_type: item.meal_type, recipe_id: item.recipe_id,
        }));
        const repeated = planMealGeneration({
            week: '2026-12-07', types: selectedTypes, replace: false, pools, existing,
        });
        expect(repeated.assignments).toEqual([]);
        expect(repeated.unfilled).toEqual(first.unfilled);
    });

    it('fills valid types and reports an empty type in a multi-type request', () => {
        const selectedTypes = types(['Déjeuner', 'Dessert']);
        const pools = buildMealGeneratorPools(recipes(7), ['Plat', 'Dessert'], selectedTypes);
        const plan = planMealGeneration({
            week: '2026-12-07', types: selectedTypes, replace: false, pools, existing: [],
        });
        expect(plan.assignments).toHaveLength(7);
        expect(plan.assignments.every((item) => item.meal_type === 'Déjeuner')).toBe(true);
        expect(plan.unfilled).toHaveLength(7);
        expect(plan.unfilled.every((item) => item.meal_type === 'Dessert')).toBe(true);
    });

    it('rejects an empty pool only when a cell actually needs filling', () => {
        const selectedTypes = types(['Dessert']);
        const pools = buildMealGeneratorPools([], ['Dessert'], selectedTypes);
        expect(() => planMealGeneration({
            week: '2026-12-07', types: selectedTypes, replace: false, pools, existing: [],
        })).toThrowError(MealGeneratorError);

        const existing = mealGeneratorDays('2026-12-07').map((date) => ({
            date, meal_type: 'Dessert', recipe_id: null,
        }));
        expect(planMealGeneration({
            week: '2026-12-07', types: selectedTypes, replace: false, pools, existing,
        }).assignments).toEqual([]);
    });
});
