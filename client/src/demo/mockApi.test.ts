import { describe, expect, it } from 'vitest';
import { MEAL_TYPE_VALUES } from '@openfamily/shared';
import { mockRequest } from './mockApi';

interface DemoGeneration {
    success: boolean;
    data: {
        generated: Array<{ id: string; date: string; meal_type: string; recipe_id: string; notes?: string | null }>;
        unfilled: Array<{ date: string; meal_type: string }>;
    };
}

const generate = (body: unknown) => mockRequest<DemoGeneration>('POST', '/api/meals/generate', body);

describe('demo meal generator', () => {
    it('keeps partial fills stable, refuses small replaces, then repeats a full replacement deterministically', async () => {
        const future = new Date();
        future.setUTCFullYear(future.getUTCFullYear() + 2);
        const week = future.toISOString().slice(0, 10);
        const first = await generate({ week, types: ['Déjeuner'], replace: false });
        expect(first.success).toBe(true);
        // The demo starts with two recipes in the common lunch/dinner pool.
        expect(first.data.generated).toHaveLength(2);
        expect(first.data.unfilled).toHaveLength(5);

        const repeatedPartial = await generate({ week, types: ['Déjeuner'], replace: false });
        expect(repeatedPartial.data.generated).toEqual([]);
        expect(repeatedPartial.data.unfilled).toEqual(first.data.unfilled);
        await expect(generate({ week, types: ['Déjeuner'], replace: true })).rejects.toThrow('pool_too_small');

        const noted = first.data.generated[0];
        await mockRequest('PUT', `/api/meal-plans/${noted.id}`, { notes: 'keep this note' });
        const multiWeek = new Date(future.getTime() + 14 * 86400000).toISOString().slice(0, 10);
        const multi = await generate({ week: multiWeek, types: ['Déjeuner', 'Snack'], replace: false });
        expect(multi.data.generated).toHaveLength(2);
        expect(multi.data.unfilled).toHaveLength(12);
        expect(multi.data.unfilled.filter((slot) => slot.meal_type === 'Snack')).toHaveLength(7);
        await expect(generate({ week: multiWeek, types: ['Snack'], replace: false })).rejects.toThrow('empty_pool');

        for (let index = 0; index < 7; index += 1) {
            await mockRequest('POST', '/api/recipes', { name: `Demo recipe ${index}`, category: 'Plat' });
        }
        const replaced = await generate({ week, types: ['Déjeuner'], replace: true });
        expect(replaced.data.generated).toHaveLength(7);
        expect(repeatedPartial.data.unfilled).toHaveLength(5);
        expect(replaced.data.unfilled).toEqual([]);
        expect(new Set(replaced.data.generated.map((meal) => meal.recipe_id)).size).toBe(7);
        expect(replaced.data.generated.find((meal) => meal.date === noted.date)?.notes).toBe('keep this note');
        const snapshot = replaced.data.generated.map((meal) => [meal.date, meal.recipe_id]);

        const repeated = await generate({ week, types: ['Déjeuner'], replace: true });
        expect(repeated.data.generated.map((meal) => [meal.date, meal.recipe_id])).toEqual(snapshot);
        expect(MEAL_TYPE_VALUES).toContain('Dessert');
    });

    it('rejects malformed input', async () => {
        await expect(generate({ week: '2027-02-30', types: ['Déjeuner'], replace: false }))
            .rejects.toThrow('invalid_generate_request');
        await expect(generate({ week: '2027-02-01', types: ['Déjeuner', 'Déjeuner'], replace: false }))
            .rejects.toThrow('invalid_generate_request');
        await expect(generate({ week: '2027-02-01', types: ['Unknown'], replace: false }))
            .rejects.toThrow('invalid_generate_request');
    });
});
