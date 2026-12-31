import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, createInvite, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { forkMigrations } from '../src/migrations/forkRegistry';
import { validateRegistry } from '../src/migrations/runner';
import {
    advanceTaskDueDate,
    expandTaskOccurrences,
    isValidRecurringTaskRow,
    parseIsoDayRange,
} from '../src/lib/taskRecurrence';
import { parseDateOnly } from '../src/lib/budgetRecurrence';
import { addDays, dayInZone, forgetFamilyTimeZones } from '../src/lib/timeZone';

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    // Fixed historical API projections need a deployment earlier than their
    // fixtures. The dedicated deployment test below overrides this timestamp.
    await query(
        `UPDATE openfamily_schema_migrations SET applied_at = '2000-01-01T00:00:00Z'
         WHERE id = 'snax/0004-task-completions'`,
    );
    parent = await registerWithPassword('parent@example.org');
    await query("UPDATE users SET timezone = 'UTC' WHERE id = $1", [parent.user.id]);
    forgetFamilyTimeZones();
});

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token = parent.token) => request(app).get(path).set(as(token));
const post = (path: string, body: unknown, token = parent.token) =>
    request(app).post(path).set(as(token)).send(body as object);
const put = (path: string, body: unknown, token = parent.token) =>
    request(app).put(path).set(as(token)).send(body as object);
const del = (path: string, token = parent.token) => request(app).delete(path).set(as(token));

const familyDay = (offset: number, zone = 'UTC'): string =>
    addDays(dayInZone(new Date(), zone), offset);

/** Wait until the request being tested is actually inside its SQL delay barrier. */
const waitForPgSleep = async (): Promise<void> => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
        const active = await query(
            `SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event = 'PgSleep'`,
        );
        if (active.rows[0].n > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Timed out waiting for the SQL delay barrier');
};

const createTask = async (body: Record<string, unknown>, token = parent.token): Promise<any> => {
    const response = await post('/api/tasks', { title: 'Corvée', ...body }, token);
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

const makeMember = async (): Promise<string> => {
    const result = await query(
        "INSERT INTO family_members (user_id, name, color) VALUES ($1, 'Kid', '#16A34A') RETURNING id",
        [parent.user.id],
    );
    return result.rows[0].id as string;
};

const completionsFor = async (taskId: string) => {
    const result = await query(
        'SELECT task_id, user_id, completed_date, created_at FROM task_completions WHERE task_id = $1 ORDER BY completed_date',
        [taskId],
    );
    return result.rows;
};

describe('migration snax/0004-task-completions', () => {
    it('keeps its registry position after snax/0003, is recorded, and creates only the lightweight journal columns, unique key and index', async () => {
        const migrationIndex = forkMigrations.findIndex((migration) => migration.id === 'snax/0004-task-completions');
        expect(migrationIndex).toBeGreaterThan(0);
        expect(forkMigrations[migrationIndex - 1]?.id).toBe('snax/0003-school-holidays');
        expect(() => validateRegistry(forkMigrations)).not.toThrow();
        const recorded = await query(
            "SELECT id FROM openfamily_schema_migrations WHERE id = 'snax/0004-task-completions'",
        );
        expect(recorded.rows).toHaveLength(1);

        const columns = await query(
            `SELECT column_name, data_type, is_nullable
             FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = 'task_completions'
             ORDER BY ordinal_position`,
        );
        expect(columns.rows).toEqual([
            { column_name: 'task_id', data_type: 'uuid', is_nullable: 'NO' },
            { column_name: 'user_id', data_type: 'uuid', is_nullable: 'NO' },
            { column_name: 'completed_date', data_type: 'date', is_nullable: 'NO' },
            { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
        ]);
        const defaultValue = await query(
            `SELECT column_default FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = 'task_completions' AND column_name = 'created_at'`,
        );
        expect(defaultValue.rows[0].column_default).toBe('now()');

        const unique = await query(
            `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
             WHERE conrelid = 'task_completions'::regclass AND contype = 'u'`,
        );
        expect(unique.rows).toHaveLength(1);
        expect(unique.rows[0].definition).toContain('UNIQUE (task_id, completed_date)');
        const index = await query(
            `SELECT indexdef FROM pg_indexes
             WHERE schemaname = current_schema() AND tablename = 'task_completions'
               AND indexname = 'idx_task_completions_task_date'`,
        );
        expect(index.rows).toHaveLength(1);
        expect(index.rows[0].indexdef).toContain('(task_id, completed_date)');

        const foreignKeys = await query(
            `SELECT confrelid::regclass::text AS referenced, confdeltype
             FROM pg_constraint
             WHERE conrelid = 'task_completions'::regclass AND contype = 'f'
             ORDER BY confrelid::regclass::text`,
        );
        expect(foreignKeys.rows).toEqual([
            { referenced: 'tasks', confdeltype: 'c' },
            { referenced: 'users', confdeltype: 'c' },
        ]);
    });
});

describe('pure theoretical task occurrence expansion', () => {
    it('expands daily and weekly rows over inclusive past and future ranges crossing month/year', () => {
        expect(expandTaskOccurrences(
            { due_date: '2026-01-03', frequency: 'Quotidien' },
            '2025-12-30',
            '2026-01-05',
        )).toEqual([
            '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02',
            '2026-01-03', '2026-01-04', '2026-01-05',
        ]);
        expect(expandTaskOccurrences(
            { due_date: '2026-01-01', frequency: 'Hebdomadaire' },
            '2025-12-15',
            '2026-01-16',
        )).toEqual([
            '2025-12-18', '2025-12-25', '2026-01-01', '2026-01-08', '2026-01-15',
        ]);
    });

    it('keeps iterative month clamp behavior in both projection directions', () => {
        expect(expandTaskOccurrences(
            { due_date: '2026-01-31', frequency: 'Mensuel' },
            '2026-01-31',
            '2026-04-30',
        )).toEqual(['2026-01-31', '2026-02-28', '2026-03-28', '2026-04-28']);
        expect(expandTaskOccurrences(
            { due_date: '2026-03-31', frequency: 'Mensuel' },
            '2026-01-01',
            '2026-03-31',
        )).toEqual(['2026-01-28', '2026-02-28', '2026-03-31']);

        // The existing public advance primitive keeps the same iterative drift.
        const february = advanceTaskDueDate(parseDateOnly('2026-01-31')!, 'Mensuel');
        expect(february.toISOString().slice(0, 10)).toBe('2026-02-28');
        expect(advanceTaskDueDate(february, 'Mensuel').toISOString().slice(0, 10)).toBe('2026-03-28');
    });

    it('expands Personnalisé day and month intervals with the shared arithmetic', () => {
        expect(expandTaskOccurrences(
            {
                due_date: '2026-01-03', frequency: 'Personnalisé',
                recurrence_custom_value: 5, recurrence_custom_unit: 'days',
            },
            '2025-12-20',
            '2026-01-15',
        )).toEqual(['2025-12-24', '2025-12-29', '2026-01-03', '2026-01-08', '2026-01-13']);
        expect(expandTaskOccurrences(
            {
                due_date: '2026-03-31', frequency: 'Personnalisé',
                recurrence_custom_value: 2, recurrence_custom_unit: 'months',
            },
            '2025-11-01',
            '2026-07-31',
        )).toEqual(['2025-11-30', '2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31']);
    });

    it('guards invalid rows and validates strict inclusive ranges', () => {
        expect(expandTaskOccurrences(
            { due_date: '2026-01-01', frequency: 'Une fois' }, '2026-01-01', '2026-01-31',
        )).toEqual([]);
        expect(expandTaskOccurrences(
            { due_date: '2026-01-01', frequency: 'Personnalisé' }, '2026-01-01', '2026-01-31',
        )).toEqual([]);
        expect(expandTaskOccurrences(
            {
                due_date: '2026-01-01', frequency: 'Personnalisé',
                recurrence_custom_value: 0, recurrence_custom_unit: 'days',
            },
            '2026-01-01',
            '2026-01-31',
        )).toEqual([]);
        expect(expandTaskOccurrences(
            { due_date: null, frequency: 'Hebdomadaire' }, '2026-01-01', '2026-01-31',
        )).toEqual([]);
        expect(expandTaskOccurrences(null, '2026-01-01', '2026-01-31')).toEqual([]);
        expect(expandTaskOccurrences(
            { due_date: '2026-01-01', frequency: 'Quotidien' }, '2026-02-30', '2026-03-01',
        )).toEqual([]);
        expect(expandTaskOccurrences(
            { due_date: '2026-01-01', frequency: 'Quotidien' }, '2026-02-01', '2026-01-01',
        )).toEqual([]);

        expect(isValidRecurringTaskRow({ due_date: null, frequency: 'Hebdomadaire' })).toBe(true);
        expect(isValidRecurringTaskRow({ due_date: null, frequency: 'Une fois' })).toBe(false);
        expect(parseIsoDayRange('2024-01-01', '2024-12-31')?.days).toBe(366);
        expect(parseIsoDayRange('2026-01-01', '2026-01-01')?.days).toBe(1);
        expect(parseIsoDayRange('2026-02-29', '2026-03-01')).toBeNull();
        expect(parseIsoDayRange('2026-01-01T00:00:00Z', '2026-01-02')).toBeNull();
        expect(parseIsoDayRange('2026-01-03', '2026-01-02')).toBeNull();
    });
});

describe('GET /api/tasks/completions', () => {
    it('returns the exact bundle shape, theoretical occurrences and family-scoped journal for every member', async () => {
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: '2026-01-08' });
        await query(
            'INSERT INTO task_completions (task_id, user_id, completed_date) VALUES ($1, $2, $3), ($1, $2, $4)',
            [task.id, parent.user.id, '2026-01-08', '2026-01-20'],
        );
        const other = await registerWithPassword('other@example.org');
        const otherTask = await createTask(
            { title: 'Other family', frequency: 'Hebdomadaire', due_date: '2026-01-08' },
            other.token,
        );
        await query(
            'INSERT INTO task_completions (task_id, user_id, completed_date) VALUES ($1, $2, $3)',
            [otherTask.id, other.user.id, '2026-01-08'],
        );
        const child = await makeChild();

        const response = await get('/api/tasks/completions?from=2026-01-01&to=2026-01-15', child.token);
        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        expect(Object.keys(response.body.data).sort()).toEqual([
            'completions', 'from', 'occurrences', 'recurringTaskIds', 'timezone', 'to',
        ]);
        expect(response.body.data.from).toBe('2026-01-01');
        expect(response.body.data.to).toBe('2026-01-15');
        expect(response.body.data.timezone).toBe('UTC');
        expect(response.body.data.recurringTaskIds).toEqual([task.id]);
        expect(response.body.data.completions).toHaveLength(1);
        expect(response.body.data.completions[0]).toMatchObject({
            task_id: task.id,
            user_id: parent.user.id,
            completed_date: '2026-01-08',
        });
        expect(Object.keys(response.body.data.completions[0]).sort()).toEqual([
            'completed_date', 'created_at', 'task_id', 'user_id',
        ]);
        expect(typeof response.body.data.completions[0].created_at).toBe('string');
        expect(response.body.data.occurrences).toEqual([
            { task_id: task.id, due_date: '2026-01-01' },
            { task_id: task.id, due_date: '2026-01-08' },
            { task_id: task.id, due_date: '2026-01-15' },
        ]);

        // The pre-existing endpoint remains a task array, not the new bundle.
        const tasks = await get('/api/tasks', child.token);
        expect(tasks.status).toBe(200);
        expect(Array.isArray(tasks.body.data)).toBe(true);
        const listed = tasks.body.data.find((entry: any) => entry.id === task.id);
        expect(listed).toMatchObject({ id: task.id, title: 'Corvée', frequency: 'Hebdomadaire' });
        expect(listed).not.toHaveProperty('completions');
        expect(listed).not.toHaveProperty('occurrences');
        expect(listed).not.toHaveProperty('recurringTaskIds');
    });

    it('lists valid undated recurring IDs in GET /api/tasks order but gives them no occurrences', async () => {
        const dated = await createTask({ title: 'Dated', frequency: 'Hebdomadaire', due_date: '2026-01-08' });
        const undatedDaily = await createTask({ title: 'Undated daily', frequency: 'Quotidien' });
        const undatedCustom = await createTask({
            title: 'Undated custom', frequency: 'Personnalisé',
            recurrence_custom_value: 2, recurrence_custom_unit: 'months',
        });
        const oneShot = await createTask({ title: 'One shot', frequency: 'Une fois' });
        const invalid = await query(
            `INSERT INTO tasks (
                user_id, title, frequency, recurrence_custom_value, recurrence_custom_unit, created_at
             ) VALUES ($1, 'Invalid custom', 'Personnalisé', 0, 'days', '2026-01-06T00:00:00') RETURNING id`,
            [parent.user.id],
        );
        await query("UPDATE tasks SET created_at = '2026-01-03T00:00:00' WHERE id = $1", [undatedDaily.id]);
        await query("UPDATE tasks SET created_at = '2026-01-04T00:00:00' WHERE id = $1", [undatedCustom.id]);
        await query("UPDATE tasks SET created_at = '2026-01-05T00:00:00' WHERE id = $1", [oneShot.id]);

        const response = await get('/api/tasks/completions?from=2026-01-01&to=2026-01-15');
        expect(response.status).toBe(200);
        const expectedIds = [dated.id, undatedCustom.id, undatedDaily.id];
        expect(response.body.data.recurringTaskIds).toEqual(expectedIds);
        expect(response.body.data.recurringTaskIds).not.toContain(oneShot.id);
        expect(response.body.data.recurringTaskIds).not.toContain(invalid.rows[0].id);
        expect(response.body.data.occurrences).toEqual([
            { task_id: dated.id, due_date: '2026-01-01' },
            { task_id: dated.id, due_date: '2026-01-08' },
            { task_id: dated.id, due_date: '2026-01-15' },
        ]);
        expect(response.body.data.occurrences.some((entry: any) => entry.task_id === undatedDaily.id)).toBe(false);
        expect(response.body.data.occurrences.some((entry: any) => entry.task_id === undatedCustom.id)).toBe(false);

        const tasks = await get('/api/tasks');
        const taskOrder = tasks.body.data
            .map((entry: any) => entry.id)
            .filter((id: string) => expectedIds.includes(id));
        expect(response.body.data.recurringTaskIds).toEqual(taskOrder);
    });

    it('validates real ISO dates, ordering and the inclusive 366-day maximum', async () => {
        const invalidPaths = [
            '/api/tasks/completions?to=2026-01-01',
            '/api/tasks/completions?from=2026-01-01',
            '/api/tasks/completions?from=2026-02-30&to=2026-03-01',
            '/api/tasks/completions?from=2026-01-01T00%3A00%3A00Z&to=2026-01-02',
            '/api/tasks/completions?from=2026-01-03&to=2026-01-02',
            '/api/tasks/completions?from=2024-01-01&to=2025-01-01',
        ];
        for (const path of invalidPaths) {
            expect((await get(path)).status, path).toBe(400);
        }
        // Leap year 2024 has exactly 366 inclusive days: allowed, not off-by-one.
        expect((await get('/api/tasks/completions?from=2024-01-01&to=2024-12-31')).status).toBe(200);
    });

    it('clips occurrences to the deployment family day without clipping the requested range or journal', async () => {
        const zone = 'Pacific/Kiritimati';
        await query('UPDATE users SET timezone = $2 WHERE id = $1', [parent.user.id, zone]);
        // 2026-01-01 11:30 UTC is already 2026-01-02 in Kiritimati (UTC+14).
        await query(
            `UPDATE openfamily_schema_migrations SET applied_at = '2026-01-01T11:30:00Z'
             WHERE id = 'snax/0004-task-completions'`,
        );
        forgetFamilyTimeZones();
        expect(dayInZone(new Date('2026-01-01T11:30:00Z'), zone)).toBe('2026-01-02');

        const task = await createTask({ frequency: 'Quotidien', due_date: '2026-01-02' });
        // A real journal row remains readable even when it predates deployment.
        await query(
            'INSERT INTO task_completions (task_id, user_id, completed_date) VALUES ($1, $2, $3)',
            [task.id, parent.user.id, '2026-01-01'],
        );

        const response = await get('/api/tasks/completions?from=2026-01-01&to=2026-01-03');
        expect(response.status).toBe(200);
        expect(response.body.data.from).toBe('2026-01-01');
        expect(response.body.data.to).toBe('2026-01-03');
        expect(response.body.data.timezone).toBe(zone);
        expect(response.body.data.occurrences).toEqual([
            { task_id: task.id, due_date: '2026-01-02' },
            { task_id: task.id, due_date: '2026-01-03' },
        ]);
        expect(response.body.data.occurrences.some((entry: any) => entry.due_date === '2026-01-01')).toBe(false);
        expect(response.body.data.completions.map((entry: any) => entry.completed_date)).toEqual(['2026-01-01']);

        const whollyBefore = await get('/api/tasks/completions?from=2025-12-30&to=2026-01-01');
        expect(whollyBefore.status).toBe(200);
        expect(whollyBefore.body.data.from).toBe('2025-12-30');
        expect(whollyBefore.body.data.to).toBe('2026-01-01');
        expect(whollyBefore.body.data.occurrences).toEqual([]);
        expect(whollyBefore.body.data.completions.map((entry: any) => entry.completed_date)).toEqual(['2026-01-01']);

        // When the requested start is later, max(from, deploymentDay) is from.
        const later = await get('/api/tasks/completions?from=2026-01-03&to=2026-01-03');
        expect(later.status).toBe(200);
        expect(later.body.data.occurrences).toEqual([
            { task_id: task.id, due_date: '2026-01-03' },
        ]);
    });

    it('is read-only: no lazy reset, task mutation, reward mutation or journal write', async () => {
        const memberId = await makeMember();
        const task = await createTask({
            frequency: 'Hebdomadaire', due_date: familyDay(-1), points: 5, assigned_to: [memberId],
        });
        await query(
            'UPDATE tasks SET is_completed = true, completed_at = NOW() WHERE id = $1',
            [task.id],
        );
        await query(
            `INSERT INTO reward_transactions (user_id, member_id, task_id, points, type, note)
             VALUES ($1, $2, $3, 5, 'earn', 'Corvée')`,
            [parent.user.id, memberId, task.id],
        );
        await query(
            'INSERT INTO task_completions (task_id, user_id, completed_date) VALUES ($1, $2, $3)',
            [task.id, parent.user.id, familyDay(-2)],
        );
        const before = await query(
            `SELECT is_completed, due_date::text, completed_at::text, pending_approval, updated_at::text
             FROM tasks WHERE id = $1`,
            [task.id],
        );
        const rewardsBefore = await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id]);

        const response = await get(
            `/api/tasks/completions?from=${familyDay(-3)}&to=${familyDay(0)}`,
        );
        expect(response.status).toBe(200);
        const after = await query(
            `SELECT is_completed, due_date::text, completed_at::text, pending_approval, updated_at::text
             FROM tasks WHERE id = $1`,
            [task.id],
        );
        expect(after.rows).toEqual(before.rows);
        expect(after.rows[0].is_completed).toBe(true);
        const rewardsAfter = await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id]);
        expect(rewardsAfter.rows[0].n).toBe(rewardsBefore.rows[0].n);
        expect(await completionsFor(task.id)).toHaveLength(1);
    });
});

describe('POST and DELETE /api/tasks/:id/completions', () => {
    it('accepts only real dates strictly before the family today', async () => {
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10) });
        const today = familyDay(0);
        const tomorrow = familyDay(1);
        expect((await post(`/api/tasks/${task.id}/completions`, { date: today })).status).toBe(400);
        expect((await post(`/api/tasks/${task.id}/completions`, { date: tomorrow })).status).toBe(400);
        expect((await post(`/api/tasks/${task.id}/completions`, {})).status).toBe(400);
        for (const date of ['not-a-date', '2026-02-30', '2026-01-01T00:00:00Z']) {
            expect((await post(`/api/tasks/${task.id}/completions`, { date })).status).toBe(400);
        }

        await query(
            'INSERT INTO task_completions (task_id, user_id, completed_date) VALUES ($1, $2, $3)',
            [task.id, parent.user.id, today],
        );
        expect((await del(`/api/tasks/${task.id}/completions/${today}`)).status).toBe(400);
        expect((await del(`/api/tasks/${task.id}/completions/${tomorrow}`)).status).toBe(400);
        expect((await del(`/api/tasks/${task.id}/completions/2026-02-30`)).status).toBe(400);
        expect(await completionsFor(task.id)).toHaveLength(1);

        expect((await post(`/api/tasks/${task.id}/completions`, { date: familyDay(-1) })).status).toBe(200);
    });

    it('enforces POST and DELETE past boundaries on the Kiritimati family day, not the UTC day', async () => {
        // At this instant UTC is still 2026-01-01 while Kiritimati (UTC+14)
        // is already 2026-01-02. Only Date is faked: HTTP and DB timers stay real.
        vi.useFakeTimers({ now: new Date('2026-01-01T11:30:00Z'), toFake: ['Date'] });
        try {
            // Issue the session token on the same faked clock as jwt.verify:
            // the test remains valid whatever the real date is when it runs.
            const login = await request(app)
                .post('/api/auth/login')
                .send({ email: 'parent@example.org', password: 'correct-horse-1' });
            expect(login.status).toBe(200);
            parent.token = login.body.data.token as string;

            const zone = 'Pacific/Kiritimati';
            await query('UPDATE users SET timezone = $2 WHERE id = $1', [parent.user.id, zone]);
            forgetFamilyTimeZones();
            const today = familyDay(0, zone);
            const yesterday = familyDay(-1, zone);
            expect(today).toBe('2026-01-02');
            expect(yesterday).toBe('2026-01-01');
            expect(familyDay(0, 'UTC')).toBe('2026-01-01');

            const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10, zone) });
            expect((await post(`/api/tasks/${task.id}/completions`, { date: yesterday })).status).toBe(200);
            expect((await completionsFor(task.id)).map((row) => row.completed_date)).toEqual([yesterday]);
            expect((await del(`/api/tasks/${task.id}/completions/${yesterday}`)).status).toBe(200);
            expect(await completionsFor(task.id)).toHaveLength(0);

            expect((await post(`/api/tasks/${task.id}/completions`, { date: today })).status).toBe(400);
            await query(
                'INSERT INTO task_completions (task_id, user_id, completed_date) VALUES ($1, $2, $3)',
                [task.id, parent.user.id, today],
            );
            expect((await del(`/api/tasks/${task.id}/completions/${today}`)).status).toBe(400);
            expect((await completionsFor(task.id)).map((row) => row.completed_date)).toEqual([today]);

            const bundle = await get(`/api/tasks/completions?from=${yesterday}&to=${today}`);
            expect(bundle.status).toBe(200);
            expect(bundle.body.data.timezone).toBe(zone);
        } finally {
            vi.useRealTimers();
            forgetFamilyTimeZones();
        }
    });

    it('allows a child, attributes the actual actor, and upserts idempotently while preserving created_at', async () => {
        const child = await makeChild();
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10) });
        const date = familyDay(-2);
        const before = await query(
            'SELECT is_completed, due_date::text, completed_at::text, pending_approval FROM tasks WHERE id = $1',
            [task.id],
        );

        const first = await post(`/api/tasks/${task.id}/completions`, { date }, child.token);
        expect(first.status).toBe(200);
        expect(first.body.data.user_id).toBe(child.user.id);
        const firstRow = (await completionsFor(task.id))[0];
        const second = await post(`/api/tasks/${task.id}/completions`, { date }, child.token);
        expect(second.status).toBe(200);
        let rows = await completionsFor(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0].user_id).toBe(child.user.id);
        expect(new Date(rows[0].created_at).getTime()).toBe(new Date(firstRow.created_at).getTime());

        // The conflict target is task+day, so another family actor replaces only
        // user_id; it neither duplicates the row nor refreshes created_at.
        expect((await post(`/api/tasks/${task.id}/completions`, { date })).status).toBe(200);
        rows = await completionsFor(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0].user_id).toBe(parent.user.id);
        expect(new Date(rows[0].created_at).getTime()).toBe(new Date(firstRow.created_at).getTime());
        const after = await query(
            'SELECT is_completed, due_date::text, completed_at::text, pending_approval FROM tasks WHERE id = $1',
            [task.id],
        );
        expect(after.rows).toEqual(before.rows);
    });

    it('proves a past POST does not mutate the current task, rewards or lazy-reset state', async () => {
        const memberId = await makeMember();
        const task = await createTask({
            frequency: 'Hebdomadaire', due_date: familyDay(-1), points: 5, assigned_to: [memberId],
        });
        await query('UPDATE tasks SET is_completed = true, completed_at = NOW() WHERE id = $1', [task.id]);
        await query(
            `INSERT INTO reward_transactions (user_id, member_id, task_id, points, type, note)
             VALUES ($1, $2, $3, 5, 'earn', 'Corvée')`,
            [parent.user.id, memberId, task.id],
        );
        const before = await query('SELECT * FROM tasks WHERE id = $1', [task.id]);

        const response = await post(`/api/tasks/${task.id}/completions`, { date: familyDay(-3) });
        expect(response.status).toBe(200);
        const after = await query('SELECT * FROM tasks WHERE id = $1', [task.id]);
        expect(after.rows).toEqual(before.rows);
        expect(after.rows[0].is_completed).toBe(true);
        const rewards = await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id]);
        expect(rewards.rows[0].n).toBe(1);
        expect(await completionsFor(task.id)).toHaveLength(1);
    });

    it('deletes the family-shared row without an actor filter and returns 404 when absent', async () => {
        const child = await makeChild();
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10) });
        const date = familyDay(-2);
        const otherDate = familyDay(-3);
        await query(
            'INSERT INTO task_completions (task_id, user_id, completed_date) VALUES ($1, $2, $3), ($1, $2, $4)',
            [task.id, parent.user.id, date, otherDate],
        );

        const removed = await del(`/api/tasks/${task.id}/completions/${date}`, child.token);
        expect(removed.status).toBe(200);
        expect(removed.body.success).toBe(true);
        expect((await completionsFor(task.id)).map((row) => row.completed_date)).toEqual([otherDate]);
        expect((await del(`/api/tasks/${task.id}/completions/${date}`, child.token)).status).toBe(404);
        expect((await completionsFor(task.id)).map((row) => row.completed_date)).toEqual([otherDate]);
    });

    it('returns 404 for malformed, unknown and cross-family IDs and 400 for nonrecurring rows', async () => {
        const yesterday = familyDay(-1);
        const oneShot = await createTask({ frequency: 'Une fois', due_date: yesterday });
        const invalid = await query(
            `INSERT INTO tasks (user_id, title, frequency, due_date)
             VALUES ($1, 'Invalid', 'Personnalisé', $2) RETURNING id`,
            [parent.user.id, yesterday],
        );
        const other = await registerWithPassword('other@example.org');
        const otherTask = await createTask(
            { frequency: 'Hebdomadaire', due_date: yesterday }, other.token,
        );
        const unknownId = '00000000-0000-4000-8000-000000000000';

        expect((await post('/api/tasks/not-a-uuid/completions', { date: yesterday })).status).toBe(404);
        expect((await del(`/api/tasks/not-a-uuid/completions/${yesterday}`)).status).toBe(404);
        expect((await post(`/api/tasks/${unknownId}/completions`, { date: yesterday })).status).toBe(404);
        expect((await del(`/api/tasks/${unknownId}/completions/${yesterday}`)).status).toBe(404);
        expect((await post(`/api/tasks/${otherTask.id}/completions`, { date: yesterday })).status).toBe(404);
        expect((await del(`/api/tasks/${otherTask.id}/completions/${yesterday}`)).status).toBe(404);
        expect((await post(`/api/tasks/${oneShot.id}/completions`, { date: yesterday })).status).toBe(400);
        expect((await del(`/api/tasks/${oneShot.id}/completions/${yesterday}`)).status).toBe(400);
        expect((await post(`/api/tasks/${invalid.rows[0].id}/completions`, { date: yesterday })).status).toBe(400);
        expect((await del(`/api/tasks/${invalid.rows[0].id}/completions/${yesterday}`)).status).toBe(400);
        expect(await completionsFor(otherTask.id)).toHaveLength(0);

        // Valid recurring tasks do not need a due date to log a real past day.
        const undated = await createTask({ frequency: 'Hebdomadaire' });
        expect((await post(`/api/tasks/${undated.id}/completions`, { date: yesterday })).status).toBe(200);
        expect((await put('/api/tasks/not-a-uuid', { is_completed: true })).status).toBe(404);
    });
});

describe('PUT /api/tasks/:id journal integration', () => {
    it('logs and deletes TODAY in the family zone with the actual actor', async () => {
        const zone = 'Pacific/Kiritimati';
        await query('UPDATE users SET timezone = $2 WHERE id = $1', [parent.user.id, zone]);
        forgetFamilyTimeZones();
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10, zone) });
        const today = dayInZone(new Date(), zone);

        expect((await put(`/api/tasks/${task.id}`, { is_completed: true })).status).toBe(200);
        let rows = await completionsFor(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ user_id: parent.user.id, completed_date: today });

        expect((await put(`/api/tasks/${task.id}`, { is_completed: false })).status).toBe(200);
        rows = await completionsFor(task.id);
        expect(rows).toHaveLength(0);
    });

    it('restores the original due date with a guard and reverses the current journal and rewards', async () => {
        const memberId = await makeMember();
        const originalDue = familyDay(0);
        const task = await createTask({
            frequency: 'Hebdomadaire', due_date: originalDue, points: 5, assigned_to: [memberId],
        });
        const completed = await put(`/api/tasks/${task.id}`, { is_completed: true });
        expect(completed.status).toBe(200);
        const completedDue = String(completed.body.data.due_date).slice(0, 10);
        expect(completedDue).toBe(familyDay(7));
        expect(await completionsFor(task.id)).toHaveLength(1);
        expect((await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id])).rows[0].n).toBe(1);

        const undone = await put(`/api/tasks/${task.id}`, {
            is_completed: false,
            due_date: originalDue,
            expected_due_date: completedDue,
            expected_completed_guard: completed.body.data.completed_at_guard,
        });
        expect(undone.status).toBe(200);
        expect(undone.body.data.is_completed).toBe(false);
        expect(undone.body.data.completed_at).toBeNull();
        expect(undone.body.data.completed_at_guard).toBeNull();
        expect(String(undone.body.data.due_date).slice(0, 10)).toBe(originalDue);
        expect(await completionsFor(task.id)).toHaveLength(0);
        expect((await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id])).rows[0].n).toBe(0);
    });

    it('rejects a stale or invalid restore guard without changing task, journal or rewards', async () => {
        const memberId = await makeMember();
        const originalDue = familyDay(0);
        const task = await createTask({
            frequency: 'Hebdomadaire', due_date: originalDue, points: 5, assigned_to: [memberId],
        });
        const completed = await put(`/api/tasks/${task.id}`, { is_completed: true });
        const completedDue = String(completed.body.data.due_date).slice(0, 10);
        const concurrentlyEditedDue = familyDay(9);
        await query('UPDATE tasks SET due_date = $2 WHERE id = $1', [task.id, concurrentlyEditedDue]);

        const stale = await put(`/api/tasks/${task.id}`, {
            is_completed: false,
            due_date: originalDue,
            expected_due_date: completedDue,
            expected_completed_guard: completed.body.data.completed_at_guard,
        });
        expect(stale.status).toBe(409);
        const stored = await query(
            'SELECT is_completed, due_date::text FROM tasks WHERE id = $1',
            [task.id],
        );
        expect(stored.rows[0].is_completed).toBe(true);
        expect(String(stored.rows[0].due_date).slice(0, 10)).toBe(concurrentlyEditedDue);
        expect(await completionsFor(task.id)).toHaveLength(1);
        expect((await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id])).rows[0].n).toBe(1);

        expect((await put(`/api/tasks/${task.id}`, {
            is_completed: false,
            due_date: originalDue,
            expected_due_date: 'not-a-date',
            expected_completed_guard: completed.body.data.completed_at_guard,
        })).status).toBe(400);
        expect((await put(`/api/tasks/${task.id}`, {
            is_completed: false,
            expected_due_date: completedDue,
            expected_completed_guard: completed.body.data.completed_at_guard,
        })).status).toBe(400);
        expect((await put(`/api/tasks/${task.id}`, {
            is_completed: false,
            due_date: originalDue,
            expected_due_date: completedDue,
            expected_completed_guard: 'not-a-guard',
        })).status).toBe(400);
    });

    it('rejects a stale completion version even when the due day is unchanged', async () => {
        const memberId = await makeMember();
        const originalDue = familyDay(0);
        const task = await createTask({
            frequency: 'Une fois', due_date: originalDue, points: 5, assigned_to: [memberId],
        });
        const completed = await put(`/api/tasks/${task.id}`, { is_completed: true });
        expect(completed.status).toBe(200);
        expect(String(completed.body.data.due_date).slice(0, 10)).toBe(originalDue);
        const expectedCompletedGuard = completed.body.data.completed_at_guard;
        expect(expectedCompletedGuard).toBeTruthy();
        await query(
            "UPDATE tasks SET completed_at = completed_at + interval '1 microsecond' WHERE id = $1",
            [task.id],
        );

        const stale = await put(`/api/tasks/${task.id}`, {
            is_completed: false,
            due_date: originalDue,
            expected_due_date: originalDue,
            expected_completed_guard: expectedCompletedGuard,
        });
        expect(stale.status).toBe(409);
        const stored = await query(
            'SELECT is_completed, extract(epoch from completed_at)::text AS completed_guard FROM tasks WHERE id = $1',
            [task.id],
        );
        expect(stored.rows[0].is_completed).toBe(true);
        expect(stored.rows[0].completed_guard).not.toBe(expectedCompletedGuard);
        expect((await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id])).rows[0].n).toBe(1);
    });

    it('does not overwrite a concurrent due-date edit during completion', async () => {
        const memberId = await makeMember();
        const originalDue = familyDay(0);
        const concurrentDue = familyDay(9);
        const task = await createTask({
            frequency: 'Quotidien', due_date: originalDue, points: 5, assigned_to: [memberId],
        });
        await query('DROP TRIGGER IF EXISTS test_delay_completion_statement ON tasks');
        await query('DROP FUNCTION IF EXISTS test_delay_completion_statement');
        await query(
            `CREATE FUNCTION test_delay_completion_statement() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN
               IF current_query() LIKE '%is_completed%' THEN PERFORM pg_sleep(2); END IF;
               RETURN NULL;
             END; $$`,
        );
        await query(
            `CREATE TRIGGER test_delay_completion_statement
             BEFORE UPDATE ON tasks FOR EACH STATEMENT
             EXECUTE FUNCTION test_delay_completion_statement()`,
        );
        let completionPromise: Promise<{ status: number }> | null = null;
        try {
            completionPromise = Promise.resolve(put(`/api/tasks/${task.id}`, { is_completed: true }));
            await waitForPgSleep();

            const edit = await put(`/api/tasks/${task.id}`, { due_date: concurrentDue });
            expect(edit.status).toBe(200);
            const completion = await completionPromise;
            expect(completion.status).toBe(409);
            const stored = await query('SELECT is_completed, due_date::text FROM tasks WHERE id = $1', [task.id]);
            expect(stored.rows[0].is_completed).toBe(false);
            expect(String(stored.rows[0].due_date).slice(0, 10)).toBe(concurrentDue);
            expect((await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id])).rows[0].n).toBe(0);
            expect(await completionsFor(task.id)).toHaveLength(0);
        } finally {
            await query('DROP TRIGGER IF EXISTS test_delay_completion_statement ON tasks');
            await query('DROP FUNCTION IF EXISTS test_delay_completion_statement');
            if (completionPromise) await Promise.resolve(completionPromise).catch(() => undefined);
        }
    });

    it('accepts the day guard on a legacy due timestamp with a time component', async () => {
        const memberId = await makeMember();
        const originalDue = familyDay(0);
        const task = await createTask({
            frequency: 'Une fois', due_date: originalDue, points: 5, assigned_to: [memberId],
        });
        await query('UPDATE tasks SET due_date = $2::timestamp WHERE id = $1', [task.id, `${originalDue} 14:30:00`]);
        const completed = await put(`/api/tasks/${task.id}`, { is_completed: true });
        expect(completed.status).toBe(200);

        const undone = await put(`/api/tasks/${task.id}`, {
            is_completed: false,
            due_date: originalDue,
            expected_due_date: originalDue,
            expected_completed_guard: completed.body.data.completed_at_guard,
        });
        expect(undone.status).toBe(200);
        expect(undone.body.data.is_completed).toBe(false);
        expect(String(undone.body.data.due_date).slice(0, 10)).toBe(originalDue);
        expect((await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id])).rows[0].n).toBe(0);
    });

    it('never deletes historical rewards when a legacy completed row has no completion timestamp', async () => {
        const memberId = await makeMember();
        const task = await createTask({
            frequency: 'Une fois', due_date: familyDay(-2), points: 5, assigned_to: [memberId],
        });
        await query('UPDATE tasks SET is_completed = true, completed_at = NULL WHERE id = $1', [task.id]);
        await query(
            `INSERT INTO reward_transactions (user_id, member_id, task_id, points, type, note, created_at)
             VALUES
                ($1, $2, $3, 5, 'earn', 'cycle ancien', NOW() - interval '2 days'),
                ($1, $2, $3, 5, 'earn', 'cycle plus ancien', NOW() - interval '3 days')`,
            [parent.user.id, memberId, task.id],
        );

        const undone = await put(`/api/tasks/${task.id}`, { is_completed: false });
        expect(undone.status).toBe(200);
        expect(undone.body.data.is_completed).toBe(false);
        expect((await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id])).rows[0].n).toBe(2);
    });

    it('awards only one cycle when two devices complete the same task concurrently', async () => {
        const memberId = await makeMember();
        const task = await createTask({
            frequency: 'Quotidien', due_date: familyDay(-1), points: 5, assigned_to: [memberId],
        });
        // Hold the first UPDATE inside a trigger until pg_stat_activity confirms
        // the barrier, then start the second request against the stale snapshot.
        // This forces a real interleaving instead of relying on a fixed delay.
        await query('DROP TRIGGER IF EXISTS test_delay_task_completion_trigger ON tasks');
        await query('DROP FUNCTION IF EXISTS test_delay_task_completion');
        await query(
            `CREATE FUNCTION test_delay_task_completion() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN PERFORM pg_sleep(1.5); RETURN NEW; END; $$`,
        );
        await query(
            `CREATE TRIGGER test_delay_task_completion_trigger
             BEFORE UPDATE ON tasks FOR EACH ROW
             WHEN (OLD.id = '${task.id}'::uuid)
             EXECUTE FUNCTION test_delay_task_completion()`,
        );
        try {
            const first = Promise.resolve(put(`/api/tasks/${task.id}`, { is_completed: true }));
            await waitForPgSleep();
            const second = Promise.resolve(put(`/api/tasks/${task.id}`, { is_completed: true }));
            const responses = await Promise.all([first, second]);
            expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
            const stored = await query('SELECT is_completed FROM tasks WHERE id = $1', [task.id]);
            expect(stored.rows[0].is_completed).toBe(true);
            expect((await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id])).rows[0].n).toBe(1);
            expect(await completionsFor(task.id)).toHaveLength(1);
        } finally {
            await query('DROP TRIGGER IF EXISTS test_delay_task_completion_trigger ON tasks');
            await query('DROP FUNCTION IF EXISTS test_delay_task_completion');
        }
    });

    it('repairs repeated true without double-advancing, double-awarding or duplicating the log', async () => {
        const memberId = await makeMember();
        const task = await createTask({
            frequency: 'Quotidien', due_date: familyDay(-1), points: 5, assigned_to: [memberId],
        });
        expect((await put(`/api/tasks/${task.id}`, { is_completed: true })).status).toBe(200);
        const firstTask = await query('SELECT due_date::text, completed_at::text FROM tasks WHERE id = $1', [task.id]);
        const firstLog = (await completionsFor(task.id))[0];
        expect(firstLog).toBeDefined();

        expect((await put(`/api/tasks/${task.id}`, { is_completed: true })).status).toBe(200);
        const secondTask = await query('SELECT due_date::text, completed_at::text FROM tasks WHERE id = $1', [task.id]);
        expect(secondTask.rows).toEqual(firstTask.rows);
        expect(await completionsFor(task.id)).toHaveLength(1);
        expect(new Date((await completionsFor(task.id))[0].created_at).getTime())
            .toBe(new Date(firstLog.created_at).getTime());
        let rewards = await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id]);
        expect(rewards.rows[0].n).toBe(1);

        // Simulate a missing grid journal cell: a repeated true repairs only it.
        await query('DELETE FROM task_completions WHERE task_id = $1', [task.id]);
        expect((await put(`/api/tasks/${task.id}`, { is_completed: true })).status).toBe(200);
        const thirdTask = await query('SELECT due_date::text, completed_at::text FROM tasks WHERE id = $1', [task.id]);
        expect(thirdTask.rows).toEqual(firstTask.rows);
        expect(await completionsFor(task.id)).toHaveLength(1);
        rewards = await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [task.id]);
        expect(rewards.rows[0].n).toBe(1);
    });

    it('keeps repeated false safe and never logs one-shot or invalid Personnalisé tasks', async () => {
        const recurring = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10) });
        const dueBefore = await query('SELECT due_date::text FROM tasks WHERE id = $1', [recurring.id]);
        expect((await put(`/api/tasks/${recurring.id}`, { is_completed: false })).status).toBe(200);
        expect((await put(`/api/tasks/${recurring.id}`, { is_completed: false })).status).toBe(200);
        expect(await completionsFor(recurring.id)).toHaveLength(0);
        expect((await query('SELECT due_date::text FROM tasks WHERE id = $1', [recurring.id])).rows)
            .toEqual(dueBefore.rows);

        const oneShot = await createTask({ frequency: 'Une fois', due_date: familyDay(10) });
        expect((await put(`/api/tasks/${oneShot.id}`, { is_completed: true })).status).toBe(200);
        expect((await put(`/api/tasks/${oneShot.id}`, { is_completed: false })).status).toBe(200);
        expect(await completionsFor(oneShot.id)).toHaveLength(0);

        const invalid = await query(
            `INSERT INTO tasks (user_id, title, frequency, due_date)
             VALUES ($1, 'Invalid', 'Personnalisé', $2) RETURNING id`,
            [parent.user.id, familyDay(10)],
        );
        expect((await put(`/api/tasks/${invalid.rows[0].id}`, { is_completed: true })).status).toBe(400);
        expect(await completionsFor(invalid.rows[0].id)).toHaveLength(0);
    });

    it('preserves the journal when the existing lazy reset clears current task state', async () => {
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(-10) });
        expect((await put(`/api/tasks/${task.id}`, { is_completed: true })).status).toBe(200);
        expect(await completionsFor(task.id)).toHaveLength(1);
        await query('UPDATE tasks SET due_date = $2 WHERE id = $1', [task.id, familyDay(-1)]);

        const list = await get('/api/tasks');
        expect(list.status).toBe(200);
        expect(list.body.data.find((entry: any) => entry.id === task.id).is_completed).toBe(false);
        const rows = await completionsFor(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0].completed_date).toBe(familyDay(0));
    });

    it('attributes a child completion and lets a different actor delete the shared day', async () => {
        const child = await makeChild();
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10) });
        expect((await put(`/api/tasks/${task.id}`, { is_completed: true }, child.token)).status).toBe(200);
        let rows = await completionsFor(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0].user_id).toBe(child.user.id);
        const createdAt = new Date(rows[0].created_at).getTime();

        // A repeated parent true changes only the actor on the conflict row.
        expect((await put(`/api/tasks/${task.id}`, { is_completed: true })).status).toBe(200);
        rows = await completionsFor(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0].user_id).toBe(parent.user.id);
        expect(new Date(rows[0].created_at).getTime()).toBe(createdAt);

        expect((await put(`/api/tasks/${task.id}`, { is_completed: false }, child.token)).status).toBe(200);
        expect(await completionsFor(task.id)).toHaveLength(0);
    });

    it('deletes today on reject, while approve leaves the journal untouched', async () => {
        const child = await makeChild();
        const memberId = await makeMember();
        const rejected = await createTask({
            frequency: 'Hebdomadaire', due_date: familyDay(10), points: 5, assigned_to: [memberId],
        });
        expect((await put(`/api/tasks/${rejected.id}`, { is_completed: true }, child.token)).status).toBe(200);
        expect((await completionsFor(rejected.id))[0].user_id).toBe(child.user.id);
        const reject = await post(`/api/tasks/${rejected.id}/reject`, {}, parent.token);
        expect(reject.status).toBe(200);
        expect(await completionsFor(rejected.id)).toHaveLength(0);
        const rejectedTask = await query(
            'SELECT is_completed, pending_approval FROM tasks WHERE id = $1',
            [rejected.id],
        );
        expect(rejectedTask.rows[0]).toEqual({ is_completed: false, pending_approval: false });

        const approved = await createTask({
            title: 'Approve me', frequency: 'Hebdomadaire', due_date: familyDay(10),
            points: 5, assigned_to: [memberId],
        });
        expect((await put(`/api/tasks/${approved.id}`, { is_completed: true }, child.token)).status).toBe(200);
        const approve = await post(`/api/tasks/${approved.id}/approve`, {}, parent.token);
        expect(approve.status).toBe(200);
        const rows = await completionsFor(approved.id);
        expect(rows).toHaveLength(1);
        expect(rows[0].user_id).toBe(child.user.id);
        const rewards = await query('SELECT count(*)::int AS n FROM reward_transactions WHERE task_id = $1', [approved.id]);
        expect(rewards.rows[0].n).toBe(1);
    });
});

describe('portable export/import of the recurring-task journal', () => {
    it('exports only family rows and restores real days with the target parent and child accounts', async () => {
        const child = await makeChild();
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10) });
        const childDay = familyDay(-1);
        const parentDay = familyDay(-2);
        expect((await post(`/api/tasks/${task.id}/completions`, { date: childDay }, child.token)).status).toBe(200);
        expect((await post(`/api/tasks/${task.id}/completions`, { date: parentDay })).status).toBe(200);

        const other = await registerWithPassword('other@example.org');
        const otherTask = await createTask(
            { frequency: 'Hebdomadaire', due_date: familyDay(10) }, other.token,
        );
        await query(
            'INSERT INTO task_completions (task_id, user_id, completed_date) VALUES ($1, $2, $3)',
            [otherTask.id, other.user.id, childDay],
        );

        const exported = await request(app).get('/api/data/export').set(as(parent.token));
        expect(exported.status).toBe(200);
        const exportedRows = exported.body.data.task_completions as any[];
        expect(exportedRows).toHaveLength(2);
        expect(exportedRows.every((row) => row.task_id === task.id)).toBe(true);
        expect(exportedRows.every((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.completed_date))).toBe(true);
        expect(exportedRows.find((row) => row.completed_date === childDay).user_id).toBe(child.user.id);
        expect(exportedRows.find((row) => row.completed_date === parentDay).user_id).toBe(parent.user.id);

        // Simulate another server: source task UUIDs are free, and the child
        // email can join the target family. The export itself remains in memory.
        await query('DELETE FROM tasks WHERE user_id = $1', [parent.user.id]);
        await query('DELETE FROM users WHERE id = $1', [child.user.id]);
        const fresh = await registerWithPassword('fresh@example.org');
        const invite = await createInvite(fresh.token, 'child@example.org');
        const joined = await request(app).post('/api/auth/register').send({
            email: 'child@example.org', password: 'correct-horse-1', name: 'Child', inviteToken: invite,
        });
        expect(joined.status).toBe(200);
        const targetChild = joined.body.data.user as { id: string };

        const imported = await request(app)
            .post('/api/data/import')
            .set(as(fresh.token))
            .send(exported.body.data);
        expect(imported.status).toBe(200);
        expect(imported.body.data.imported.task_completions).toBe(2);

        const restored = await query(
            `SELECT c.task_id, c.user_id,
                    to_char(c.completed_date, 'YYYY-MM-DD') AS completed_date, c.created_at
             FROM task_completions c
             JOIN tasks t ON t.id = c.task_id
             WHERE t.user_id = $1
             ORDER BY c.completed_date`,
            [fresh.user.id],
        );
        expect(restored.rows).toHaveLength(2);
        const restoredChild = restored.rows.find((row) => row.completed_date === childDay);
        const restoredParent = restored.rows.find((row) => row.completed_date === parentDay);
        expect(restoredChild).toMatchObject({ task_id: task.id, user_id: targetChild.id });
        expect(restoredChild.user_id).not.toBe(child.user.id);
        expect(restoredParent).toMatchObject({ task_id: task.id, user_id: fresh.user.id });
        for (const exportedRow of exportedRows) {
            const restoredRow = restored.rows.find((row) => row.completed_date === exportedRow.completed_date);
            expect(new Date(restoredRow.created_at).toISOString()).toBe(exportedRow.created_at);
        }

        const bundle = await get(
            `/api/tasks/completions?from=${parentDay}&to=${childDay}`,
            fresh.token,
        );
        expect(bundle.status).toBe(200);
        expect(bundle.body.data.recurringTaskIds).toEqual([task.id]);
        expect(bundle.body.data.completions).toHaveLength(2);
    });

    it('skips malformed, unknown and cross-family rows and makes a second import a no-op', async () => {
        const task = await createTask({ frequency: 'Hebdomadaire', due_date: familyDay(10) });
        const validDate = familyDay(-1);
        expect((await post(`/api/tasks/${task.id}/completions`, { date: validDate })).status).toBe(200);
        const other = await registerWithPassword('other-defensive@example.org');
        const otherTask = await createTask(
            { frequency: 'Hebdomadaire', due_date: familyDay(10) }, other.token,
        );

        const exported = await request(app).get('/api/data/export').set(as(parent.token));
        expect(exported.status).toBe(200);
        const valid = exported.body.data.task_completions[0];
        exported.body.data.task_completions.push(
            { ...valid, task_id: 'not-a-uuid' },
            { ...valid, task_id: '00000000-0000-4000-8000-000000000001' },
            { ...valid, user_id: '00000000-0000-4000-8000-000000000002' },
            { ...valid, completed_date: '2026-02-30' },
            { ...valid, completed_date: '0000-01-01' },
            { ...valid, completed_date: '0099-01-01' },
            { ...valid, task_id: otherTask.id },
        );

        await query('DELETE FROM tasks WHERE user_id = $1', [parent.user.id]);
        const fresh = await registerWithPassword('fresh-defensive@example.org');
        const imported = await request(app)
            .post('/api/data/import')
            .set(as(fresh.token))
            .send(exported.body.data);
        expect(imported.status).toBe(200);
        expect(imported.body.data.imported.task_completions).toBe(1);

        const restored = await query(
            `SELECT c.user_id, to_char(c.completed_date, 'YYYY-MM-DD') AS completed_date, c.created_at
             FROM task_completions c
             JOIN tasks t ON t.id = c.task_id
             WHERE t.user_id = $1`,
            [fresh.user.id],
        );
        expect(restored.rows).toHaveLength(1);
        expect(restored.rows[0]).toMatchObject({ user_id: fresh.user.id, completed_date: validDate });

        const second = await request(app)
            .post('/api/data/import')
            .set(as(fresh.token))
            .send(exported.body.data);
        expect(second.status).toBe(200);
        expect(second.body.data.imported.task_completions).toBe(0);
        const afterSecond = await query(
            `SELECT c.user_id, to_char(c.completed_date, 'YYYY-MM-DD') AS completed_date, c.created_at
             FROM task_completions c
             JOIN tasks t ON t.id = c.task_id
             WHERE t.user_id = $1`,
            [fresh.user.id],
        );
        expect(afterSecond.rows).toEqual(restored.rows);
    });
});
