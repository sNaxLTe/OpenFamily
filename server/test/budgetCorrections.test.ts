import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
});

const bearer = (token = parent.token) => ({ Authorization: `Bearer ${token}` });
const post = (path: string, body: unknown, token = parent.token) =>
    request(app).post(path).set(bearer(token)).send(body as object);
const put = (path: string, body: unknown, token = parent.token) =>
    request(app).put(path).set(bearer(token)).send(body as object);
const get = (path: string, token = parent.token) =>
    request(app).get(path).set(bearer(token));

const addEntry = (body: Record<string, unknown> = {}) =>
    post('/api/budget/entries', {
        category: 'Alimentation',
        amount: 50,
        description: 'Courses',
        date: '2026-06-10',
        is_expense: true,
        ...body,
    });

const addRecurring = (body: Record<string, unknown> = {}) =>
    post('/api/budget/recurring', {
        label: 'Loyer',
        amount: 100,
        category: 'Logement',
        start_date: '2026-01-05',
        ...body,
    });

const makeMember = async (name: string, ownerId = parent.user.id) => {
    const result = await query(
        'INSERT INTO family_members (user_id, name) VALUES ($1, $2) RETURNING id',
        [ownerId, name]
    );
    return result.rows[0].id as string;
};

describe('PUT /api/budget/entries partial updates', () => {
    it('preserves assigned_to when old or current clients omit the field', async () => {
        const memberId = await makeMember('Léa');
        const created = await addEntry({ assigned_to: memberId });
        expect(created.status).toBe(200);
        const id = created.body.data.id;

        const descriptionOnly = await put(`/api/budget/entries/${id}`, { description: 'Nouveau libellé' });
        expect(descriptionOnly.status).toBe(200);
        expect(descriptionOnly.body.data.assigned_to).toBe(memberId);

        // Shape used by the client before assigned_to was added explicitly.
        const legacyClientPayload = await put(`/api/budget/entries/${id}`, {
            category: 'Alimentation',
            amount: 60,
            description: 'Courses hebdomadaires',
            date: '2026-06-10',
            is_expense: true,
            add_to_calendar: false,
            paperless_document_id: null,
        });
        expect(legacyClientPayload.status).toBe(200);
        expect(legacyClientPayload.body.data.assigned_to).toBe(memberId);
        expect(legacyClientPayload.body.data.amount).toBe(60);
    });

    it('still unassigns on explicit null or empty string and validates the member family', async () => {
        const first = await makeMember('Léa');
        const second = await makeMember('Noah');
        const created = await addEntry({ assigned_to: first });
        const id = created.body.data.id;

        const reassigned = await put(`/api/budget/entries/${id}`, { assigned_to: second });
        expect(reassigned.status).toBe(200);
        expect(reassigned.body.data.assigned_to).toBe(second);

        const unassigned = await put(`/api/budget/entries/${id}`, { assigned_to: null });
        expect(unassigned.status).toBe(200);
        expect(unassigned.body.data.assigned_to).toBeNull();

        await put(`/api/budget/entries/${id}`, { assigned_to: first });
        const emptied = await put(`/api/budget/entries/${id}`, { assigned_to: '' });
        expect(emptied.status).toBe(200);
        expect(emptied.body.data.assigned_to).toBeNull();

        const other = await registerWithPassword('other@example.org');
        const foreignMember = await makeMember('Foreign', other.user.id);
        const refused = await put(`/api/budget/entries/${id}`, { assigned_to: foreignMember });
        expect(refused.status).toBe(400);
        expect((await get('/api/budget/entries')).body.data[0].assigned_to).toBeNull();
    });

    it('uses the same positive amount rule as POST and preserves an omitted amount', async () => {
        const created = await addEntry();
        const id = created.body.data.id;

        for (const amount of [0, -5, -0.01, 'abc']) {
            const refused = await put(`/api/budget/entries/${id}`, { amount });
            expect(refused.status).toBe(400);
        }
        expect((await get('/api/budget/entries')).body.data[0].amount).toBe(50);

        const omitted = await put(`/api/budget/entries/${id}`, { description: 'Sans montant' });
        expect(omitted.status).toBe(200);
        expect(omitted.body.data.amount).toBe(50);

        const valid = await put(`/api/budget/entries/${id}`, { amount: 0.01 });
        expect(valid.status).toBe(200);
        expect(valid.body.data.amount).toBe(0.01);
    });
});

describe('GET /api/budget/limits scope', () => {
    it('keeps the historical default and adds monthly/annual filters', async () => {
        await query(
            `INSERT INTO budget_limits (user_id, category, monthly_limit, month, year)
             VALUES ($1, 'Alimentation', 500, 6, 2026),
                    ($1, 'Loisirs', 1200, NULL, 2026)`,
            [parent.user.id]
        );

        const all = await get('/api/budget/limits');
        expect(all.status).toBe(200);
        expect(all.body.data).toHaveLength(2);

        const monthly = await get('/api/budget/limits?scope=monthly');
        expect(monthly.body.data).toHaveLength(1);
        expect(monthly.body.data[0].month).toBe(6);

        const annual = await get('/api/budget/limits?scope=annual');
        expect(annual.body.data).toHaveLength(1);
        expect(annual.body.data[0].month).toBeNull();

        const filtered = await get('/api/budget/limits?scope=monthly&month=6&year=2026');
        expect(filtered.body.data).toHaveLength(1);
        expect((await get('/api/budget/limits?scope=unknown')).status).toBe(400);
    });
});

describe('recurring annual committed consistency', () => {
    it('matches the real schedule on a leap year, with intervals, income, ended and inactive series', async () => {
        await addRecurring({ label: 'Daily', amount: 1, start_date: '2028-01-01', recurrence_frequency: 'daily' });
        await addRecurring({ label: 'Biweekly', amount: 10, start_date: '2028-01-03', recurrence_frequency: 'weekly', recurrence_interval: 2 });
        await addRecurring({ label: 'Income', amount: 1000, start_date: '2028-01-01', is_expense: false });
        await addRecurring({ label: 'Ended', amount: 50, start_date: '2028-01-10', recurrence_until: '2028-03-10' });
        await addRecurring({ label: 'Every two years', amount: 500, start_date: '2027-03-01', recurrence_frequency: 'yearly', recurrence_interval: 2 });
        const inactive = (await addRecurring({ label: 'Inactive', amount: 70, start_date: '2028-01-01' })).body.data;
        await query('UPDATE recurring_expenses SET is_active = false WHERE id = $1', [inactive.id]);

        const registry = await get('/api/budget/recurring?as_of=2028-06-15');
        const schedule = await get('/api/budget/recurring/schedule?start_date=2028-01-01&end_date=2028-12-31');
        expect(registry.status).toBe(200);
        expect(schedule.status).toBe(200);

        const expectedBySeries = new Map<string, number>();
        for (const occurrence of schedule.body.data as Array<{ series_id: string; is_expense: boolean; amount: number }>) {
            if (!occurrence.is_expense) continue;
            expectedBySeries.set(
                occurrence.series_id,
                (expectedBySeries.get(occurrence.series_id) ?? 0) + Number(occurrence.amount)
            );
        }

        for (const row of registry.body.data as Array<{ id: string; label: string; annual_committed: number }>) {
            expect(row.annual_committed, row.label).toBeCloseTo(expectedBySeries.get(row.id) ?? 0, 2);
        }
        const byLabel = Object.fromEntries(registry.body.data.map((row: any) => [row.label, row]));
        expect(byLabel.Daily.annual_committed).toBe(366);
        expect(byLabel.Income.annual_committed).toBe(0);
        expect(byLabel.Ended.annual_committed).toBe(150);
        expect(byLabel['Every two years'].annual_committed).toBe(0);
        expect(byLabel.Inactive.annual_committed).toBe(0);

        const registryTotal = registry.body.data.reduce((sum: number, row: any) => sum + row.annual_committed, 0);
        const scheduleTotal = schedule.body.data
            .filter((row: any) => row.is_expense)
            .reduce((sum: number, row: any) => sum + Number(row.amount), 0);
        expect(registryTotal).toBeCloseTo(scheduleTotal, 2);
    });
});

describe('forecast opening balance semantics', () => {
    it('excludes manually disabled series but keeps an active series until recurrence_until', async () => {
        await post('/api/budget/entries', {
            category: 'Salaire', amount: 1000, date: '2026-06-10', is_expense: false,
        });
        await addRecurring({
            label: 'Ended but active', amount: 100, start_date: '2026-01-05', recurrence_until: '2026-03-05',
        });
        const disabled = (await addRecurring({ label: 'Disabled', amount: 500, start_date: '2026-01-05' })).body.data;
        await query('UPDATE recurring_expenses SET is_active = false WHERE id = $1', [disabled.id]);

        const res = await get('/api/budget/forecast?months=1&variable_months=0&as_of=2026-06-15');
        expect(res.status).toBe(200);
        // 1000 income - three occurrences of the active ended series (300).
        // The manually disabled series contributes nothing, as in statistics.
        expect(res.body.data.opening_balance).toBe(700);
        expect(res.body.data.months[0].recurring_expenses).toBe(0);
        expect(res.body.data.months[0].cumulative_balance).toBe(700);
    });
});
