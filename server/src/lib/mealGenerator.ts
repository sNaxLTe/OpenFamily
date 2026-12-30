import { createHash } from 'node:crypto';
import { MEAL_TYPE_VALUES, type MealType } from '@openfamily/shared';

export const MEAL_GENERATOR_ALGORITHM = 'openfamily-meal-generator-v1';
export const MEAL_GENERATOR_DAYS = 7;

export interface MealGeneratorRecipe {
    id: string;
    category: string | null;
    tags: unknown;
    updated_at: string | Date | null;
}

export type MealPoolSource = 'categories' | 'tags' | 'empty';

export interface MealGeneratorPool {
    mealType: MealType;
    source: MealPoolSource;
    recipes: MealGeneratorRecipe[];
}

export interface ExistingMealSlot {
    date: string;
    meal_type: string;
    recipe_id: string | null;
}

export interface MealAssignment {
    date: string;
    meal_type: MealType;
    recipe_id: string;
}

export interface UnfilledMealSlot {
    date: string;
    meal_type: MealType;
}

export interface MealGenerationPlan {
    assignments: MealAssignment[];
    unfilled: UnfilledMealSlot[];
    pools: Array<{ meal_type: MealType; size: number; source: MealPoolSource }>;
}

export type MealGeneratorErrorCode = 'empty_pool' | 'pool_too_small';

export class MealGeneratorError extends Error {
    constructor(
        readonly code: MealGeneratorErrorCode,
        readonly mealType: MealType,
        readonly available: number,
        readonly required: number,
    ) {
        super(code);
        this.name = 'MealGeneratorError';
    }
}

// Categories are family-customizable: aliases are matched without case or
// accents, then restricted to the family's effective recipe category list.
const CATEGORY_ALIASES: Record<MealType, readonly string[]> = {
    'Petit-déjeuner': ['Petit-déjeuner'],
    'Déjeuner': ['Déjeuner', 'Dîner', 'Plat', 'Entrée'],
    'Dîner': ['Déjeuner', 'Dîner', 'Plat', 'Entrée'],
    'Snack': ['Snack', 'Goûter'],
    'Dessert': ['Dessert'],
};

// M2 tags are a fallback only: a non-empty category pool always wins.
const TAG_ALIASES: Record<MealType, readonly string[]> = {
    'Petit-déjeuner': ['petit-dejeuner', 'petit dejeuner', 'breakfast', 'brunch', 'desayuno', 'early'],
    'Déjeuner': ['dejeuner', 'diner', 'lunch', 'dinner', 'plat', 'entree', 'main', 'almuerzo', 'comida'],
    'Dîner': ['dejeuner', 'diner', 'lunch', 'dinner', 'plat', 'entree', 'main', 'cena', 'jantar'],
    'Snack': ['snack', 'gouter', 'collation', 'encas', 'merienda', 'lanche'],
    'Dessert': ['dessert', 'patisserie', 'sucre', 'cake', 'cookie', 'postre', 'sobremesa'],
};

export const foldMealGeneratorText = (value: unknown): string =>
    String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim()
        .replace(/[\s_\-]+/g, ' ');

const tagsOf = (value: unknown): string[] => {
    if (!Array.isArray(value)) return [];
    return value.flatMap((tag) => {
        if (typeof tag === 'string') return [tag];
        if (tag && typeof tag === 'object' && typeof (tag as { name?: unknown }).name === 'string') {
            return [(tag as { name: string }).name];
        }
        return [];
    });
};

const byId = (a: MealGeneratorRecipe, b: MealGeneratorRecipe): number => a.id.localeCompare(b.id);

export const canonicalMealTypes = (types: readonly MealType[]): MealType[] =>
    MEAL_TYPE_VALUES.filter((type) => types.includes(type));

/** Validates the public request and puts it in canonical order. Duplicates are rejected. */
export const parseMealGeneratorTypes = (value: unknown): MealType[] | null => {
    if (!Array.isArray(value) || value.length === 0) return null;
    if (!value.every((type) => typeof type === 'string' && (MEAL_TYPE_VALUES as readonly string[]).includes(type))) {
        return null;
    }
    const types = value as MealType[];
    if (new Set(types).size !== types.length) return null;
    return canonicalMealTypes(types);
};

export const buildMealGeneratorPools = (
    recipes: MealGeneratorRecipe[],
    effectiveCategories: readonly string[],
    types: readonly MealType[],
): MealGeneratorPool[] => {
    const effective = new Set(effectiveCategories.map(foldMealGeneratorText));
    return canonicalMealTypes(types).map((mealType) => {
        const categories = new Set(
            CATEGORY_ALIASES[mealType]
                .map(foldMealGeneratorText)
                .filter((category) => effective.has(category)),
        );
        const categoryMatches = recipes.filter((recipe) => categories.has(foldMealGeneratorText(recipe.category)));
        if (categoryMatches.length > 0) {
            return { mealType, source: 'categories', recipes: [...categoryMatches].sort(byId) };
        }

        const tags = new Set(TAG_ALIASES[mealType].map(foldMealGeneratorText));
        const tagMatches = recipes.filter((recipe) =>
            tagsOf(recipe.tags).some((tag) => tags.has(foldMealGeneratorText(tag))));
        return {
            mealType,
            source: tagMatches.length > 0 ? 'tags' : 'empty',
            recipes: [...tagMatches].sort(byId),
        };
    });
};

const timestampOf = (value: string | Date | null): string => {
    if (value instanceof Date) return value.toISOString();
    return value ?? '';
};

/** Version of the actual pool, not of the whole recipe library. */
export const mealGeneratorPoolVersion = (recipes: readonly MealGeneratorRecipe[]): string => {
    const signatures = recipes.map((recipe) => JSON.stringify([
        recipe.id,
        timestampOf(recipe.updated_at),
        foldMealGeneratorText(recipe.category),
        [...new Set(tagsOf(recipe.tags).map(foldMealGeneratorText))].sort(),
    ]));
    signatures.sort();
    return createHash('sha256').update(JSON.stringify(signatures)).digest('hex');
};

export const computeMealGeneratorSeed = (
    week: string,
    types: readonly MealType[],
    pools: readonly MealGeneratorPool[],
): string => {
    const canonical = canonicalMealTypes(types);
    const byType = new Map(pools.map((pool) => [pool.mealType, pool]));
    return createHash('sha256').update(JSON.stringify([
        MEAL_GENERATOR_ALGORITHM,
        week,
        canonical,
        canonical.map((type) => [type, mealGeneratorPoolVersion(byType.get(type)?.recipes ?? [])]),
    ])).digest('hex');
};

const rankingHash = (seed: string, mealType: MealType, recipeId: string): string =>
    createHash('sha256').update(`${seed}:${mealType}:${recipeId}`).digest('hex');

export const rankMealGeneratorPool = (
    seed: string,
    mealType: MealType,
    recipes: readonly MealGeneratorRecipe[],
): MealGeneratorRecipe[] =>
    recipes
        .map((recipe) => ({ recipe, hash: rankingHash(seed, mealType, recipe.id) }))
        .sort((a, b) => a.hash.localeCompare(b.hash) || a.recipe.id.localeCompare(b.recipe.id))
        .map(({ recipe }) => recipe);

export const mealGeneratorDays = (week: string): string[] => {
    const [year, month, day] = week.split('-').map(Number);
    if (!Number.isInteger(year) || year < 1000 || year > 9999
        || !Number.isInteger(month) || month < 1 || month > 12
        || !Number.isInteger(day) || day < 1 || day > 31) {
        throw new RangeError('Invalid meal generator week');
    }
    return Array.from({ length: MEAL_GENERATOR_DAYS }, (_, index) => {
        // setUTCFullYear does not map years 0–99 to 1900–1999 like Date.UTC.
        const moved = new Date(0);
        moved.setUTCFullYear(year, month - 1, day + index);
        if (moved.getUTCFullYear() > 9999) throw new RangeError('Meal generator week exceeds PostgreSQL date range');
        return moved.toISOString().slice(0, 10);
    });
};

/**
 * Pure planning rules. The route applies the returned assignments in one
 * transaction; this function never writes and never uses randomness.
 */
export const planMealGeneration = ({
    week,
    types,
    replace,
    pools,
    existing,
}: {
    week: string;
    types: readonly MealType[];
    replace: boolean;
    pools: readonly MealGeneratorPool[];
    existing: readonly ExistingMealSlot[];
}): MealGenerationPlan => {
    const canonical = canonicalMealTypes(types);
    const days = mealGeneratorDays(week);
    const seed = computeMealGeneratorSeed(week, canonical, pools);
    const poolByType = new Map(pools.map((pool) => [pool.mealType, pool]));
    const assignments: MealAssignment[] = [];
    const unfilled: UnfilledMealSlot[] = [];
    const poolReport: MealGenerationPlan['pools'] = [];

    for (const mealType of canonical) {
        const pool = poolByType.get(mealType) ?? { mealType, source: 'empty' as const, recipes: [] };
        const existingForType = existing.filter((slot) => slot.meal_type === mealType);
        poolReport.push({ meal_type: mealType, size: pool.recipes.length, source: pool.source });

        if (replace) {
            // Replacing a whole week with a smaller pool would either duplicate
            // recipes or delete the cells left over. Refuse before any write.
            if (pool.recipes.length < MEAL_GENERATOR_DAYS) {
                throw new MealGeneratorError('pool_too_small', mealType, pool.recipes.length, MEAL_GENERATOR_DAYS);
            }
            const ranked = rankMealGeneratorPool(seed, mealType, pool.recipes);
            days.forEach((date, index) => {
                assignments.push({ date, meal_type: mealType, recipe_id: ranked[index].id });
            });
            continue;
        }

        const occupied = new Set(existingForType.map((slot) => String(slot.date).slice(0, 10)));
        const missingDays = days.filter((date) => !occupied.has(date));
        if (missingDays.length === 0) continue;
        if (pool.recipes.length === 0) {
            // One empty type must not block other selected types. Its cells are
            // reported; only an entirely empty selection fails the request below.
            for (const date of missingDays) unfilled.push({ date, meal_type: mealType });
            continue;
        }

        // Existing recipes stay untouched and are not introduced a second time.
        const used = new Set(
            existingForType.map((slot) => slot.recipe_id).filter((id): id is string => Boolean(id)),
        );
        const available = pool.recipes.filter((recipe) => !used.has(recipe.id));
        const ranked = rankMealGeneratorPool(seed, mealType, available);
        const fillCount = Math.min(missingDays.length, ranked.length);
        for (let index = 0; index < fillCount; index += 1) {
            assignments.push({ date: missingDays[index], meal_type: mealType, recipe_id: ranked[index].id });
        }
        for (const date of missingDays.slice(fillCount)) unfilled.push({ date, meal_type: mealType });
    }

    if (assignments.length === 0 && unfilled.length > 0
        && canonical.every((mealType) => (poolByType.get(mealType)?.recipes.length ?? 0) === 0)) {
        const mealType = canonical.find((type) => unfilled.some((slot) => slot.meal_type === type)) ?? canonical[0];
        throw new MealGeneratorError(
            'empty_pool',
            mealType,
            0,
            unfilled.filter((slot) => slot.meal_type === mealType).length,
        );
    }

    return { assignments, unfilled, pools: poolReport };
};
