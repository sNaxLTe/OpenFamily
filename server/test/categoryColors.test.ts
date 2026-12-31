import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { coreMigrations } from '../src/migrations/registry';
import { annualMigrations } from '../src/migrations/annual';
import { forkMigrations } from '../src/migrations/forkRegistry';
import { validateRegistry } from '../src/migrations/runner';
import { parseCustomCategoryColors } from '../src/routes/categories';

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
});

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (token = parent.token) => request(app).get('/api/categories').set(as(token));
const put = (body: unknown, token = parent.token) =>
    request(app).put('/api/categories').set(as(token)).send(body as object);

const budgetBody = (categories: string[], colors?: Record<string, unknown>, renames?: Record<string, string>) => ({
    module: 'budget',
    categories,
    ...(colors !== undefined ? { colors } : {}),
    ...(renames !== undefined ? { renames } : {}),
});

const makeChild = async (): Promise<{ token: string; user: { id: string } }> => {
    const child = await registerWithPassword('child@example.org');
    await query(
        "UPDATE users SET family_owner_id = $1, role = 'enfant' WHERE id = $2",
        [parent.user.id, child.user.id],
    );
    const login = await request(app)
        .post('/api/auth/login')
        .send({ email: 'child@example.org', password: 'correct-horse-1' });
    expect(login.status).toBe(200);
    return { token: login.body.data.token as string, user: child.user };
};

describe('stored category color parsing', () => {
    it('accepts only a JSON object of unique, non-reserved #rrggbb values', () => {
        expect(parseCustomCategoryColors(null)).toEqual({ budget: {} });
        expect(parseCustomCategoryColors('not json')).toEqual({ budget: {} });
        expect(parseCustomCategoryColors(JSON.stringify({ budget: {
            Logement: '#FF0000',
            Alimentation: '#ff0000',
            Transport: '#9ca3af',
            Santé: '#6B7280',
            Loisirs: 'red',
            Maison: 42,
            Assurance: '#00ff00',
        } }))).toEqual({ budget: { Logement: '#ff0000', Assurance: '#00ff00' } });
    });
});

describe('migration snax/0006-budget-category-colors', () => {
    it('validates in the combined registry, is recorded, and adds a nullable family setting', async () => {
        expect(() => validateRegistry([...coreMigrations, ...annualMigrations, ...forkMigrations])).not.toThrow();
        expect(forkMigrations.map((migration) => migration.id)).toContain('snax/0006-budget-category-colors');
        const recorded = await query(
            "SELECT id FROM openfamily_schema_migrations WHERE id = 'snax/0006-budget-category-colors'",
        );
        expect(recorded.rows).toHaveLength(1);
        const column = await query(
            "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'custom_category_colors'",
        );
        expect(column.rows).toHaveLength(1);
        expect(column.rows[0].is_nullable).toBe('YES');
    });
});

describe('Budget category color routes', () => {
    it('defaults to no override and keeps the existing category shape additive', async () => {
        const response = await get();
        expect(response.status).toBe(200);
        expect(response.body.data.categories.budget).toContain('Logement');
        expect(response.body.data.colors).toEqual({ budget: {} });
    });

    it('saves normalized colors for the whole family; children read but cannot edit', async () => {
        const child = await makeChild();
        const saved = await put(budgetBody(
            ['Logement', 'Alimentation'],
            { Logement: '#FF0000', Alimentation: '#00FF00' },
        ));
        expect(saved.status).toBe(200);
        expect(saved.body.data.colors.budget).toEqual({ Logement: '#ff0000', Alimentation: '#00ff00' });

        const childRead = await get(child.token);
        expect(childRead.status).toBe(200);
        expect(childRead.body.data.colors.budget).toEqual({ Logement: '#ff0000', Alimentation: '#00ff00' });
        const childWrite = await put(budgetBody(['Logement'], { Logement: '#0000ff' }), child.token);
        expect(childWrite.status).toBe(403);
        expect((await get()).body.data.colors.budget).toEqual({ Logement: '#ff0000', Alimentation: '#00ff00' });
    });

    it('rejects malformed, unknown, duplicate and reserved colors without changing the saved map', async () => {
        const initial = await put(budgetBody(['Logement', 'Alimentation'], { Logement: '#ff0000' }));
        expect(initial.status).toBe(200);
        const invalidBodies = [
            budgetBody(['Logement'], []),
            budgetBody(['Logement'], { Logement: '#fff' }),
            budgetBody(['Logement'], { Logement: 'red' }),
            budgetBody(['Logement'], { Logement: 42 }),
            budgetBody(['Logement'], { Inconnue: '#00ff00' }),
            budgetBody(['Logement', 'Alimentation'], { Logement: '#00ff00', Alimentation: '#00FF00' }),
            budgetBody(['Logement'], { Logement: '#9ca3af' }),
            budgetBody(['Logement'], { Logement: '#6B7280' }),
            { module: 'shopping', categories: ['Alimentation'], colors: { Alimentation: '#ff0000' } },
        ];
        for (const body of invalidBodies) {
            const response = await put(body);
            expect(response.status).toBe(400);
        }
        expect((await get()).body.data.colors.budget).toEqual({ Logement: '#ff0000' });
    });

    it('treats a supplied map as complete while older clients preserve colors through renames and removals', async () => {
        const initial = await put(budgetBody(
            ['Logement', 'Alimentation', 'Transport'],
            { Logement: '#ff0000', Alimentation: '#00ff00', Transport: '#0000ff' },
        ));
        expect(initial.status).toBe(200);

        const renamed = await put(budgetBody(
            ['Logement', 'Courses', 'Transport'],
            undefined,
            { Alimentation: 'Courses' },
        ));
        expect(renamed.status).toBe(200);
        expect(renamed.body.data.colors.budget).toEqual({ Logement: '#ff0000', Courses: '#00ff00', Transport: '#0000ff' });

        const removed = await put(budgetBody(['Logement', 'Courses']));
        expect(removed.status).toBe(200);
        expect(removed.body.data.colors.budget).toEqual({ Logement: '#ff0000', Courses: '#00ff00' });

        const otherModule = await put({ module: 'shopping', categories: ['Alimentation', 'Autre'] });
        expect(otherModule.status).toBe(200);
        expect(otherModule.body.data.colors.budget).toEqual({ Logement: '#ff0000', Courses: '#00ff00' });

        const complete = await put(budgetBody(['Logement', 'Courses'], { Courses: '#123abc' }));
        expect(complete.status).toBe(200);
        expect(complete.body.data.colors.budget).toEqual({ Courses: '#123abc' });
    });

    it('rejects rename swaps and chains without collapsing rows or dropping colors', async () => {
        const initial = await put(budgetBody(
            ['A', 'B', 'C'],
            { A: '#ff0000', B: '#00ff00', C: '#0000ff' },
        ));
        expect(initial.status).toBe(200);
        for (const category of ['A', 'B', 'C']) {
            const created = await request(app)
                .post('/api/budget/entries')
                .set(as(parent.token))
                .send({ category, amount: 10, date: '2026-01-01', description: category, is_expense: true });
            expect(created.status).toBe(200);
        }

        const swap = await put(budgetBody(['B', 'A', 'C'], undefined, { A: 'B', B: 'A' }));
        expect(swap.status).toBe(400);
        const chain = await put(budgetBody(['B', 'C'], undefined, { A: 'B', B: 'C' }));
        expect(chain.status).toBe(400);

        const unchanged = await get();
        expect(unchanged.body.data.categories.budget).toEqual(['A', 'B', 'C']);
        expect(unchanged.body.data.colors.budget).toEqual({ A: '#ff0000', B: '#00ff00', C: '#0000ff' });
        const rows = await query('SELECT category FROM budget_entries WHERE user_id = $1 ORDER BY category', [parent.user.id]);
        expect(rows.rows.map((row: { category: string }) => row.category)).toEqual(['A', 'B', 'C']);
    });

    it('ignores corrupt or unknown stored values on read', async () => {
        await query(
            'UPDATE users SET custom_category_colors = $1 WHERE id = $2',
            [JSON.stringify({ budget: {
                Logement: '#FF0000', Alimentation: '#ff0000', Inconnue: '#00ff00', Transport: '#9ca3af',
            } }), parent.user.id],
        );
        const response = await get();
        expect(response.status).toBe(200);
        expect(response.body.data.colors.budget).toEqual({ Logement: '#ff0000' });
    });

    it('preserves colors through portable export and import', async () => {
        await put(budgetBody(['Logement', 'Alimentation'], { Logement: '#ff0000' }));
        const exported = await request(app).get('/api/data/export').set(as(parent.token));
        expect(exported.status).toBe(200);
        expect(JSON.parse(exported.body.data.family_settings.custom_category_colors)).toEqual({
            budget: { Logement: '#ff0000' },
        });

        const fresh = await registerWithPassword('fresh@example.org');
        const imported = await request(app)
            .post('/api/data/import')
            .set(as(fresh.token))
            .send(exported.body.data);
        expect(imported.status).toBe(200);
        const restored = await get(fresh.token);
        expect(restored.status).toBe(200);
        expect(restored.body.data.colors.budget).toEqual({ Logement: '#ff0000' });
        expect(restored.body.data.categories.budget).toEqual(['Logement', 'Alimentation']);
    });
});
