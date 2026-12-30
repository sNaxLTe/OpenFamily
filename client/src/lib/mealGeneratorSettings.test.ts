import { describe, expect, it } from 'vitest';
import {
    defaultMealGeneratorSettings,
    loadMealGeneratorSettings,
    mealGeneratorSettingsKey,
    normalizeMealGeneratorSettings,
    saveMealGeneratorSettings,
} from './mealGeneratorSettings';

describe('meal generator settings', () => {
    it('defaults to lunch and dinner without replacing existing meals', () => {
        expect(defaultMealGeneratorSettings()).toEqual({ types: ['Déjeuner', 'Dîner'], replace: false });
        expect(normalizeMealGeneratorSettings(null)).toEqual(defaultMealGeneratorSettings());
        expect(normalizeMealGeneratorSettings({ types: [] })).toEqual(defaultMealGeneratorSettings());
        expect(normalizeMealGeneratorSettings({ types: ['Bogus'], replace: true })).toEqual(defaultMealGeneratorSettings());
    });

    it('drops unknown values, deduplicates and restores canonical order', () => {
        expect(normalizeMealGeneratorSettings({
            types: ['Dîner', 'Unknown', 'Déjeuner', 'Dîner', 'Dessert'],
            replace: true,
        })).toEqual({ types: ['Déjeuner', 'Dîner', 'Dessert'], replace: true });
        expect(normalizeMealGeneratorSettings({ types: ['Dessert'] })).toEqual({
            types: ['Dessert'], replace: false,
        });
    });

    it('round-trips per account and device key', () => {
        const values = new Map<string, string>();
        const storage = {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => { values.set(key, value); },
        };
        saveMealGeneratorSettings('user-1', { types: ['Dessert'], replace: true }, storage);
        saveMealGeneratorSettings('user-2', { types: ['Snack'], replace: false }, storage);

        expect(mealGeneratorSettingsKey('user-1')).toBe('openfamily.mealGenerator.user-1');
        expect(loadMealGeneratorSettings('user-1', storage)).toEqual({ types: ['Dessert'], replace: true });
        expect(loadMealGeneratorSettings('user-2', storage)).toEqual({ types: ['Snack'], replace: false });
        expect(loadMealGeneratorSettings('missing', storage)).toEqual(defaultMealGeneratorSettings());
        expect(loadMealGeneratorSettings(undefined, storage)).toEqual(defaultMealGeneratorSettings());
    });

    it('falls back safely on corrupt JSON or refused storage', () => {
        const corrupt = { getItem: () => '{not json' };
        expect(loadMealGeneratorSettings('user-1', corrupt)).toEqual(defaultMealGeneratorSettings());
        const refused = {
            getItem: () => { throw new Error('refused'); },
            setItem: () => { throw new Error('refused'); },
        };
        expect(loadMealGeneratorSettings('user-1', refused)).toEqual(defaultMealGeneratorSettings());
        expect(() => saveMealGeneratorSettings('user-1', defaultMealGeneratorSettings(), refused)).not.toThrow();
    });
});
