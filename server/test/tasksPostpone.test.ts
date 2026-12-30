import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { formatDateOnly } from '../src/lib/budgetRecurrence';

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

const day = (offset: number): string => formatDateOnly(new Date(Date.now() + offset * 86_400_000));

const createTask = async (body: Record<string, unknown>, token = parent.token): Promise<any> => {
    const response = await post('/api/tasks', { title: 'Report me', ...body }, token);
    expect(response.status).toBe(200);
    return response.body.data;
};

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

describe('W5 postpone through the existing partial PUT contract', () => {
    it('accepts due_date alone and preserves every other field', async () => {
        const task = await createTask({
            description: 'Keep this description',
            priority: 'Haute',
            due_date: day(-2),
            estimated_minutes: 20,
        });
        const response = await put(`/api/tasks/${task.id}`, { due_date: day(0) });
        expect(response.status).toBe(200);
        expect(String(response.body.data.due_date).slice(0, 10)).toBe(day(0));
        expect(response.body.data.title).toBe('Report me');
        expect(response.body.data.description).toBe('Keep this description');
        expect(response.body.data.priority).toBe('Haute');
        expect(response.body.data.estimated_minutes).toBe(20);
        expect(response.body.data.is_completed).toBe(false);
    });

    it('returns 404 for an unknown id or a task outside the family', async () => {
        const task = await createTask({ due_date: day(-1) });
        const missing = await put('/api/tasks/00000000-0000-0000-0000-000000000000', { due_date: day(0) });
        expect(missing.status).toBe(404);

        const other = await registerWithPassword('other@example.org');
        const outside = await put(`/api/tasks/${task.id}`, { due_date: day(0) }, other.token);
        expect(outside.status).toBe(404);
    });

    it('keeps task permissions: a child can postpone a family task', async () => {
        const task = await createTask({ due_date: day(-1) });
        const child = await makeChild();
        const response = await put(`/api/tasks/${task.id}`, { due_date: day(0) }, child.token);
        expect(response.status).toBe(200);
        expect(String(response.body.data.due_date).slice(0, 10)).toBe(day(0));
    });

    it('does not complete or recalculate a recurring task when only due_date changes', async () => {
        const task = await createTask({ due_date: day(-3), frequency: 'Hebdomadaire' });
        const response = await put(`/api/tasks/${task.id}`, { due_date: day(1) });
        expect(response.status).toBe(200);
        expect(String(response.body.data.due_date).slice(0, 10)).toBe(day(1));
        expect(response.body.data.frequency).toBe('Hebdomadaire');
        expect(response.body.data.is_completed).toBe(false);

        const repeated = await put(`/api/tasks/${task.id}`, { due_date: day(1) });
        expect(repeated.status).toBe(200);
        expect(String(repeated.body.data.due_date).slice(0, 10)).toBe(day(1));
        expect(repeated.body.data.is_completed).toBe(false);
        const journal = await query('SELECT task_id FROM task_completions WHERE task_id = $1', [task.id]);
        expect(journal.rows).toHaveLength(0);
    });
});
