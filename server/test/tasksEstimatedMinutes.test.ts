import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { coreMigrations } from '../src/migrations/registry';
import { annualMigrations } from '../src/migrations/annual';
import { forkMigrations } from '../src/migrations/forkRegistry';
import { validateRegistry } from '../src/migrations/runner';
import { normalizeEstimatedMinutesInput } from '../src/lib/taskRecurrence';

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
});

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const post = (path: string, body: unknown, token = parent.token) =>
    request(app).post(path).set(as(token)).send(body as object);
const put = (path: string, body: unknown, token = parent.token) =>
    request(app).put(path).set(as(token)).send(body as object);
const get = (path: string, token = parent.token) => request(app).get(path).set(as(token));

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

describe('unit: normalizeEstimatedMinutesInput', () => {
    it('distinguishes absent, cleared and valid bounded values', () => {
        expect(normalizeEstimatedMinutesInput({})).toEqual({ ok: true, value: undefined });
        expect(normalizeEstimatedMinutesInput({ estimated_minutes: null })).toEqual({ ok: true, value: null });
        expect(normalizeEstimatedMinutesInput({ estimated_minutes: '  ' })).toEqual({ ok: true, value: null });
        expect(normalizeEstimatedMinutesInput({ estimated_minutes: 1 })).toEqual({ ok: true, value: 1 });
        expect(normalizeEstimatedMinutesInput({ estimated_minutes: 480 })).toEqual({ ok: true, value: 480 });
        expect(normalizeEstimatedMinutesInput({ estimated_minutes: ' 15 ' })).toEqual({ ok: true, value: 15 });
    });

    it('rejects non-integers, out-of-range values and coercible non-numbers', () => {
        for (const value of [0, -1, 481, 1.5, 'abc', '0x10', '1e2', '', true, false, [], {}, Number.NaN]) {
            if (value === '') continue; // empty string is the documented clear value
            expect(normalizeEstimatedMinutesInput({ estimated_minutes: value })).toEqual({
                ok: false,
                field: 'estimated_minutes',
            });
        }
    });
});

describe('migration snax/0005-tasks-estimated-minutes', () => {
    it('validates in the combined registry, is recorded, and adds the nullable CHECK column', async () => {
        expect(() => validateRegistry([...coreMigrations, ...annualMigrations, ...forkMigrations])).not.toThrow();
        expect(forkMigrations.map((migration) => migration.id)).toContain('snax/0005-tasks-estimated-minutes');
        const recorded = await query(
            "SELECT id FROM openfamily_schema_migrations WHERE id = 'snax/0005-tasks-estimated-minutes'",
        );
        expect(recorded.rows).toHaveLength(1);
        const column = await query(
            "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'tasks' AND column_name = 'estimated_minutes'",
        );
        expect(column.rows).toHaveLength(1);
        expect(column.rows[0].is_nullable).toBe('YES');
        const check = await query(
            "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'tasks'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%estimated_minutes%'",
        );
        expect(check.rows).toHaveLength(1);
        expect(check.rows[0].definition).toContain('estimated_minutes');
        expect(check.rows[0].definition).toContain('480');
    });

    it('enforces the bounds on direct SQL writes too', async () => {
        for (const value of [0, 481]) {
            await expect(query(
                'INSERT INTO tasks (user_id, title, estimated_minutes) VALUES ($1, $2, $3)',
                [parent.user.id, 'Invalid duration', value],
            )).rejects.toThrow(/estimated_minutes|check/i);
        }
        const count = await query('SELECT count(*)::int AS count FROM tasks');
        expect(count.rows[0].count).toBe(0);
    });
});

describe('tasks estimated_minutes routes', () => {
    it('creates with a duration, defaults to NULL, and exposes the additive GET shape', async () => {
        const timed = await post('/api/tasks', { title: 'Timed', estimated_minutes: 25 });
        expect(timed.status).toBe(200);
        expect(timed.body.data.estimated_minutes).toBe(25);
        const untimed = await post('/api/tasks', { title: 'Untimed' });
        expect(untimed.status).toBe(200);
        expect(untimed.body.data.estimated_minutes).toBeNull();

        const list = await get('/api/tasks');
        expect(list.status).toBe(200);
        expect(list.body.data).toHaveLength(2);
        expect(list.body.data.every((task: Record<string, unknown>) => Object.hasOwn(task, 'estimated_minutes'))).toBe(true);
    });

    it('rejects invalid POST values with 400 and writes nothing', async () => {
        for (const value of [0, 481, 1.5, 'abc', '0x10', '1e2', true, [], {}]) {
            const response = await post('/api/tasks', { title: 'Invalid', estimated_minutes: value });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe('Invalid estimated_minutes');
        }
        const count = await query('SELECT count(*)::int AS count FROM tasks');
        expect(count.rows[0].count).toBe(0);
    });

    it('updates and clears through PUT, while an invalid update preserves the stored value', async () => {
        const created = await post('/api/tasks', { title: 'Editable', estimated_minutes: 20 });
        const id = created.body.data.id;
        const updated = await put(`/api/tasks/${id}`, { estimated_minutes: 30 });
        expect(updated.status).toBe(200);
        expect(updated.body.data.estimated_minutes).toBe(30);

        const invalid = await put(`/api/tasks/${id}`, { estimated_minutes: 481 });
        expect(invalid.status).toBe(400);
        const preserved = await get('/api/tasks');
        expect(preserved.body.data[0].estimated_minutes).toBe(30);

        const cleared = await put(`/api/tasks/${id}`, { estimated_minutes: null });
        expect(cleared.status).toBe(200);
        expect(cleared.body.data.estimated_minutes).toBeNull();
    });

    it('preserves the duration through a portable export and import', async () => {
        await post('/api/tasks', { title: 'Portable timed', estimated_minutes: 25 });
        const exported = await request(app).get('/api/data/export').set(as(parent.token));
        expect(exported.status).toBe(200);
        expect(exported.body.data.tasks).toHaveLength(1);
        expect(exported.body.data.tasks[0].estimated_minutes).toBe(25);

        await query('DELETE FROM tasks WHERE user_id = $1', [parent.user.id]);
        const fresh = await registerWithPassword('fresh@example.org');
        const imported = await request(app)
            .post('/api/data/import')
            .set(as(fresh.token))
            .send(exported.body.data);
        expect(imported.status).toBe(200);
        const restored = await get('/api/tasks', fresh.token);
        expect(restored.body.data).toHaveLength(1);
        expect(restored.body.data[0].estimated_minutes).toBe(25);
    });

    it('drops an invalid portable duration instead of rolling back the whole import', async () => {
        await post('/api/tasks', { title: 'Portable invalid', estimated_minutes: 25 });
        const exported = await request(app).get('/api/data/export').set(as(parent.token));
        exported.body.data.tasks[0].estimated_minutes = 481;

        await query('DELETE FROM tasks WHERE user_id = $1', [parent.user.id]);
        const fresh = await registerWithPassword('fresh@example.org');
        const imported = await request(app)
            .post('/api/data/import')
            .set(as(fresh.token))
            .send(exported.body.data);
        expect(imported.status).toBe(200);
        const restored = await get('/api/tasks', fresh.token);
        expect(restored.body.data).toHaveLength(1);
        expect(restored.body.data[0].estimated_minutes).toBeNull();
    });

    it('keeps task permissions: a child can create and edit the optional duration', async () => {
        const child = await makeChild();
        const created = await post('/api/tasks', { title: 'Child timed', estimated_minutes: 15 }, child.token);
        expect(created.status).toBe(200);
        expect(created.body.data.estimated_minutes).toBe(15);
        const updated = await put(`/api/tasks/${created.body.data.id}`, { estimated_minutes: 45 }, child.token);
        expect(updated.status).toBe(200);
        expect(updated.body.data.estimated_minutes).toBe(45);
    });
});
