import { MEAL_TYPE_VALUES, type MealType } from '@openfamily/shared';

export interface MealGeneratorSettings {
    types: MealType[];
    replace: boolean;
}

export const defaultMealGeneratorSettings = (): MealGeneratorSettings => ({
    types: ['Déjeuner', 'Dîner'],
    replace: false,
});

export const mealGeneratorSettingsKey = (userId: string): string => `openfamily.mealGenerator.${userId}`;

/** Stored settings are untrusted: unknown types are dropped and an empty selection
 * falls back to the safe default (never an accidental replace-all). */
export const normalizeMealGeneratorSettings = (raw: unknown): MealGeneratorSettings => {
    const fallback = defaultMealGeneratorSettings();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
    const candidate = raw as { types?: unknown; replace?: unknown };
    const requested = Array.isArray(candidate.types) ? candidate.types : [];
    const selected = MEAL_TYPE_VALUES.filter((type) => requested.includes(type));
    const hasValidTypes = selected.length > 0;
    return {
        types: hasValidTypes ? [...selected] : fallback.types,
        replace: hasValidTypes && typeof candidate.replace === 'boolean' ? candidate.replace : fallback.replace,
    };
};

export const loadMealGeneratorSettings = (
    userId: string | undefined,
    storage: Pick<Storage, 'getItem'> = localStorage,
): MealGeneratorSettings => {
    if (!userId) return defaultMealGeneratorSettings();
    try {
        const raw = storage.getItem(mealGeneratorSettingsKey(userId));
        return raw ? normalizeMealGeneratorSettings(JSON.parse(raw)) : defaultMealGeneratorSettings();
    } catch {
        return defaultMealGeneratorSettings();
    }
};

export const saveMealGeneratorSettings = (
    userId: string,
    settings: MealGeneratorSettings,
    storage: Pick<Storage, 'setItem'> = localStorage,
): void => {
    try {
        storage.setItem(mealGeneratorSettingsKey(userId), JSON.stringify(normalizeMealGeneratorSettings(settings)));
    } catch {
        // Private mode or a full disk: the in-memory choice still works.
    }
};
