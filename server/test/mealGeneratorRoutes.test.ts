import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { issueAccessToken } from '../src/lib/authTokens';

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const week = '2026-12-07';

const generate = (body: unknown, token = parent.token) =>
    request(app).post('/api/meals/generate').set(bearer(token)).send(body);

const addRecipes = async (count: number, category = 'Plat', tags: string[] = []): Promise<string[]> => {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
        const result = await query(
            `INSERT INTO recipes (user_id, name, category, ingredients, instructions, tags)
             VALUES ($1, $2, $3, '[]'::jsonb, '[]'::jsonb, $4::jsonb)
             RETURNING id`,
            [parent.user.id, `Recipe ${index + 1}`, category, JSON.stringify(tags)],
        );
        ids.push(result.rows[0].id);
    }
    return ids;
};

const mealRows = async () => {
    const result = await query(
        `SELECT id, date, meal_type, recipe_id, custom_meal, notes
         FROM meal_plans WHERE user_id = $1 ORDER BY date, meal_type`,
        [parent.user.id],
    );
    return result.rows;
};

describe('POST /api/meals/generate validation and meal type Dessert', () => {
    it('requires auth and a strict week/types/replace contract', async () => {
        const valid = { week, types: ['Déjeuner'], replace: false };
        expect((await request(app).post('/api/meals/generate').send(valid)).status).toBe(401);

        const invalid: unknown[] = [
            { ...valid, week: '2026-02-30' },
            { ...valid, week: '07/12/2026' },
            { ...valid, week: '0099-01-01' },
            { ...valid, week: '9999-12-26' },
            { ...valid, types: [] },
            { ...valid, types: ['Déjeuner', 'Déjeuner'] },
            { ...valid, types: ['Unknown'] },
            { ...valid, replace: 'false' },
            { week, types: ['Déjeuner'] },
        ];
        for (const body of invalid) {
            const response = await generate(body);
            expect(response.status, JSON.stringify(body)).toBe(400);
            expect(response.body.error).toBe('invalid_generate_request');
        }
    });

    it('creates, upserts, updates and lists Dessert like the other meal types', async () => {
        const created = await request(app).post('/api/meal-plans').set(bearer(parent.token)).send({
            date: week, meal_type: 'Dessert', custom_meal: 'Cake', notes: 'first',
        });
        expect(created.status).toBe(200);

        const upserted = await request(app).post('/api/meal-plans').set(bearer(parent.token)).send({
            date: week, meal_type: 'Dessert', custom_meal: 'Tarte', notes: 'second',
        });
        expect(upserted.status).toBe(200);
        expect(upserted.body.data.id).toBe(created.body.data.id);

        const updated = await request(app).put(`/api/meal-plans/${created.body.data.id}`)
            .set(bearer(parent.token)).send({ meal_type: 'Dessert', custom_meal: 'Pie' });
        expect(updated.status).toBe(200);
        expect(updated.body.data.meal_type).toBe('Dessert');
        expect(updated.body.data.custom_meal).toBe('Pie');

        const listed = await request(app).get('/api/meal-plans?start_date=2026-12-07&end_date=2026-12-13')
            .set(bearer(parent.token));
        expect(listed.status).toBe(200);
        expect(listed.body.data).toHaveLength(1);
        expect(listed.body.data[0]).toMatchObject({ meal_type: 'Dessert', custom_meal: 'Pie' });
    });

    it('keeps the existing meal-edit permissions for child accounts', async () => {
        await addRecipes(7);
        const child = await query(
            `INSERT INTO users (email, name, role, family_owner_id)
             VALUES ('child@example.org', 'Child', 'enfant', $1)
             RETURNING id, family_owner_id, token_version`,
            [parent.user.id],
        );
        const token = issueAccessToken(child.rows[0]);

        const response = await generate({ week, types: ['Déjeuner'], replace: true }, token);
        expect(response.status).toBe(200);
        expect(response.body.data.generated).toHaveLength(7);

        const dessert = await request(app).post('/api/meal-plans').set(bearer(token)).send({
            date: week, meal_type: 'Dessert', custom_meal: 'Fruit salad',
        });
        expect(dessert.status).toBe(200);
    });
});

describe('POST /api/meals/generate write rules', () => {
    it('is deterministic and replace touches only the selected types', async () => {
        await addRecipes(7);
        await query(
            `INSERT INTO meal_plans (user_id, date, meal_type, custom_meal, notes)
             VALUES ($1, $2, 'Snack', 'Keep snack', 'snack note'),
                    ($1, $2, 'Dessert', 'Keep dessert', 'dessert note'),
                    ($1, $2, 'Déjeuner', 'Old lunch', 'keep lunch note')`,
            [parent.user.id, week],
        );

        const first = await generate({ week, types: ['Dîner', 'Déjeuner'], replace: true });
        expect(first.status).toBe(200);
        expect(first.body.data.end).toBe('2026-12-13');
        expect(first.body.data.generated).toHaveLength(14);
        expect(first.body.data.unfilled).toEqual([]);

        const snapshot = async () => {
            const rows = await mealRows();
            return Object.fromEntries(rows
                .filter((row) => row.meal_type === 'Déjeuner' || row.meal_type === 'Dîner')
                .map((row) => [`${row.date}|${row.meal_type}`, row.recipe_id]));
        };
        const firstSnapshot = await snapshot();
        for (const mealType of ['Déjeuner', 'Dîner']) {
            const assigned = Object.entries(firstSnapshot).filter(([key]) => key.endsWith(`|${mealType}`));
            expect(assigned).toHaveLength(7);
            expect(new Set(assigned.map(([, recipeId]) => recipeId)).size).toBe(7);
        }

        const second = await generate({ week, types: ['Déjeuner', 'Dîner'], replace: true });
        expect(second.status).toBe(200);
        expect(await snapshot()).toEqual(firstSnapshot);

        const untouched = (await mealRows()).filter((row) => row.meal_type === 'Snack' || row.meal_type === 'Dessert');
        expect(untouched).toHaveLength(2);
        expect(untouched.map((row) => [row.meal_type, row.custom_meal, row.notes])).toEqual([
            ['Dessert', 'Keep dessert', 'dessert note'],
            ['Snack', 'Keep snack', 'snack note'],
        ]);
        const replacedLunch = (await mealRows()).find((row) => row.meal_type === 'Déjeuner' && row.date === week);
        expect(replacedLunch).toMatchObject({ custom_meal: null, notes: 'keep lunch note' });
        expect(replacedLunch.recipe_id).toBeTruthy();
    });

    it('non-replace preserves every existing row and a repeated generation is a no-op', async () => {
        const recipeIds = await addRecipes(7);
        await query(
            `INSERT INTO meal_plans (user_id, date, meal_type, recipe_id, custom_meal, notes)
             VALUES ($1, '2026-12-07', 'Déjeuner', $2, NULL, 'keep recipe note'),
                    ($1, '2026-12-08', 'Déjeuner', NULL, 'Custom', 'keep custom note')`,
            [parent.user.id, recipeIds[0]],
        );

        const first = await generate({ week, types: ['Déjeuner'], replace: false });
        expect(first.status).toBe(200);
        expect(first.body.data.generated).toHaveLength(5);
        expect(first.body.data.unfilled).toEqual([]);

        const rows = await mealRows();
        expect(rows).toHaveLength(7);
        expect(rows.find((row) => row.date === '2026-12-07')).toMatchObject({
            recipe_id: recipeIds[0], notes: 'keep recipe note',
        });
        expect(rows.find((row) => row.date === '2026-12-08')).toMatchObject({
            recipe_id: null, custom_meal: 'Custom', notes: 'keep custom note',
        });
        const used = rows.map((row) => row.recipe_id).filter(Boolean);
        expect(new Set(used).size).toBe(used.length);
        const snapshot = rows.map((row) => ({ ...row }));

        const repeated = await generate({ week, types: ['Déjeuner'], replace: false });
        expect(repeated.status).toBe(200);
        expect(repeated.body.data.generated).toEqual([]);
        expect(repeated.body.data.unfilled).toEqual([]);
        expect(await mealRows()).toEqual(snapshot);
    });

    it('reports partial fills, keeps them stable, and refuses a small replace without writes', async () => {
        await addRecipes(3);
        const first = await generate({ week, types: ['Déjeuner'], replace: false });
        expect(first.status).toBe(200);
        expect(first.body.data.generated).toHaveLength(3);
        expect(first.body.data.unfilled).toHaveLength(4);
        const snapshot = await mealRows();

        const repeated = await generate({ week, types: ['Déjeuner'], replace: false });
        expect(repeated.status).toBe(200);
        expect(repeated.body.data.generated).toEqual([]);
        expect(repeated.body.data.unfilled).toEqual(first.body.data.unfilled);
        expect(await mealRows()).toEqual(snapshot);

        const refused = await generate({ week, types: ['Déjeuner'], replace: true });
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ error: 'pool_too_small', available: 3, required: 7 });
        expect(await mealRows()).toEqual(snapshot);
    });

    it('fills valid types and reports an empty type instead of blocking the whole request', async () => {
        await addRecipes(7);
        const response = await generate({ week, types: ['Déjeuner', 'Dessert'], replace: false });
        expect(response.status).toBe(200);
        expect(response.body.data.generated).toHaveLength(7);
        expect(response.body.data.unfilled).toHaveLength(7);
        expect(response.body.data.unfilled.every((slot: { meal_type: string }) => slot.meal_type === 'Dessert')).toBe(true);
        expect(response.body.data.pools).toEqual([
            { meal_type: 'Déjeuner', size: 7, source: 'categories' },
            { meal_type: 'Dessert', size: 0, source: 'empty' },
        ]);
        expect(await mealRows()).toHaveLength(7);

        const onlyEmpty = await generate({ week, types: ['Dessert'], replace: false });
        expect(onlyEmpty.status).toBe(409);
        expect(onlyEmpty.body.error).toBe('empty_pool');
        expect(await mealRows()).toHaveLength(7);
    });

    it('reports an empty pool and uses normalized tags as fallback', async () => {
        const empty = await generate({ week, types: ['Dessert'], replace: false });
        expect(empty.status).toBe(409);
        expect(empty.body.error).toBe('empty_pool');
        expect(await mealRows()).toEqual([]);

        await addRecipes(1, 'Autre', ['Pâtisserie']);
        const fallback = await generate({ week, types: ['Dessert'], replace: false });
        expect(fallback.status).toBe(200);
        expect(fallback.body.data.generated).toHaveLength(1);
        expect(fallback.body.data.unfilled).toHaveLength(6);
        expect(fallback.body.data.pools[0]).toMatchObject({ meal_type: 'Dessert', size: 1, source: 'tags' });
    });

    it('never uses another family’s recipes', async () => {
        const other = await registerWithPassword('other@example.org');
        for (let index = 0; index < 7; index += 1) {
            await query(
                `INSERT INTO recipes (user_id, name, category, ingredients, instructions)
                 VALUES ($1, $2, 'Plat', '[]'::jsonb, '[]'::jsonb)`,
                [other.user.id, `Other ${index}`],
            );
        }
        const response = await generate({ week, types: ['Déjeuner'], replace: true });
        expect(response.status).toBe(409);
        expect(response.body.error).toBe('pool_too_small');
        expect(await mealRows()).toEqual([]);
    });

    it('rolls back every upsert when one write fails', async () => {
        await addRecipes(7);
        await query(
            `INSERT INTO meal_plans (user_id, date, meal_type, custom_meal, notes)
             SELECT $1, day::date, 'Déjeuner', 'old', 'keep'
             FROM generate_series('2026-12-07'::date, '2026-12-13'::date, interval '1 day') AS day`,
            [parent.user.id],
        );
        await query(
            `CREATE FUNCTION fail_meal_generator_test() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN RAISE EXCEPTION 'forced meal generator test failure'; END;
             $$`,
        );
        await query(
            `CREATE TRIGGER fail_meal_generator_test
             BEFORE INSERT OR UPDATE ON meal_plans
             FOR EACH ROW WHEN (NEW.date = DATE '2026-12-09')
             EXECUTE FUNCTION fail_meal_generator_test()`,
        );

        try {
            const response = await generate({ week, types: ['Déjeuner'], replace: true });
            expect(response.status).toBe(500);
            const rows = await mealRows();
            expect(rows).toHaveLength(7);
            expect(rows.every((row) => row.custom_meal === 'old' && row.notes === 'keep' && row.recipe_id === null)).toBe(true);
        } finally {
            await query('DROP TRIGGER IF EXISTS fail_meal_generator_test ON meal_plans');
            await query('DROP FUNCTION IF EXISTS fail_meal_generator_test()');
        }
    });
});
