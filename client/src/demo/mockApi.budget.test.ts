import { describe, expect, it } from 'vitest';
import { mockRequest } from './mockApi';

// Targeted tests of the demo mock's budget/annual/forecast routes. They mirror
// the wire shapes of server/src/routes/budget.ts and kakeibo.ts so the static
// demo pages (Budget, annual view, registry, Explorer, forecast card, annual
// Kakeibo) exercise the same states as against a real server.
//
// The store is module-level and shared by the tests of this file (like the
// existing mockApi.test.ts): mutations persist between tests, so the tests are
// ordered — read-only assertions first, mutations last — and use their own
// categories/labels so they never depend on each other's leftovers.

interface Wire {
    success: boolean;
    data: any;
}

const get = (endpoint: string) => mockRequest<Wire>('GET', endpoint);
const pad = (n: number) => String(n).padStart(2, '0');

const now = new Date();
const year = now.getFullYear();
const month = now.getMonth() + 1;
const today = `${year}-${pad(month)}-${pad(now.getDate())}`;
const monthKey = `${year}-${pad(month)}`;

// Seed amounts (client/src/demo/seed.ts): one-off entries of the current month
// and four legacy monthly series (debit days 5, 10, 15, 8).
const SEED_ENTRY_EXPENSES = 84.3 + 60 + 32 + 45; // 221.3
const SEED_ENTRY_INCOME = 1500;
const SEED_RECURRING_EXPENSES = 950 + 110 + 39.9 + 75; // 1174.9 per month
const SEED_SALARY_INCOME = 2600 + 2100; // 4700 per month

describe('demo portable export (format 2.1)', () => {
    it('exports version 2.1 with the monthly/annual budget limits split', async () => {
        // An annual row must ride in `annual_budget_limits`, not `budget_limits`.
        await mockRequest('PUT', '/api/budget/limits/annual', {
            category: 'ExportAnnuel', annual_limit: 600, year,
        });
        const res = await get('/api/data/export');
        expect(res.success).toBe(true);
        expect(res.data.format).toBe('openfamily-portable');
        expect(res.data.version).toBe('2.1');
        expect(res.data.scope).toBe('family');
        // The portable keys replace the camelCase store key.
        expect(res.data.budgetLimits).toBeUndefined();
        expect(Array.isArray(res.data.budget_limits)).toBe(true);
        expect(Array.isArray(res.data.annual_budget_limits)).toBe(true);
        expect(res.data.budget_limits.every((l: any) => l.month !== null && l.month !== undefined)).toBe(true);
        expect(res.data.annual_budget_limits.every((l: any) => l.month === null)).toBe(true);
        const annual = res.data.annual_budget_limits.find((l: any) => l.category === 'ExportAnnuel');
        expect(annual).toBeDefined();
        expect(annual.monthly_limit).toBe(600);
        expect(annual.year).toBe(year);
        // The seed's two monthly limits stay in `budget_limits`.
        expect(res.data.budget_limits.some((l: any) => l.category === 'Alimentation')).toBe(true);
        expect(res.data.budget_limits.some((l: any) => l.category === 'ExportAnnuel')).toBe(false);
    });

    it('echoes version 2.1 on import', async () => {
        const res = await mockRequest<Wire>('POST', '/api/data/import', { format: 'openfamily-portable', version: '2.1' });
        expect(res.data.version).toBe('2.1');
    });
});

describe('demo GET /api/budget/limits scope', () => {
    it('partitions all|monthly|annual and rejects an unknown scope', async () => {
        const all = await get('/api/budget/limits');
        const monthly = await get('/api/budget/limits?scope=monthly');
        const annual = await get('/api/budget/limits?scope=annual');
        expect(all.data.length).toBe(monthly.data.length + annual.data.length);
        expect(monthly.data.length).toBeGreaterThanOrEqual(2); // the seed's l1/l2
        expect(monthly.data.every((l: any) => l.month !== null && l.month !== undefined)).toBe(true);
        expect(annual.data.every((l: any) => l.month === null)).toBe(true);
        // The default (no scope) is the historical unfiltered behaviour.
        const def = await get('/api/budget/limits');
        expect(def.data.length).toBe(all.data.length);
        // month/year filters still apply on top of the scope.
        const filtered = await get(`/api/budget/limits?month=${month}&year=${year}&scope=monthly`);
        expect(filtered.data.length).toBeGreaterThanOrEqual(2);
        expect(filtered.data.every((l: any) => l.month === month && l.year === year)).toBe(true);
        await expect(get('/api/budget/limits?scope=bogus'))
            .rejects.toThrow('scope must be all, monthly or annual');
    });
});

describe('demo annual budget limits (annual/0002)', () => {
    it('upserts, lists, deletes annual rows with month kept NULL', async () => {
        const put = await mockRequest<Wire>('PUT', '/api/budget/limits/annual', {
            category: 'Vacances', annual_limit: 1200, year,
        });
        expect(put.data.month).toBeNull();
        expect(put.data.monthly_limit).toBe(1200);
        expect(put.data.year).toBe(year);

        // Same category + year updates in place (the server's ON CONFLICT target).
        const put2 = await mockRequest<Wire>('PUT', '/api/budget/limits/annual', {
            category: 'Vacances', annual_limit: 1500, year,
        });
        expect(put2.data.id).toBe(put.data.id);
        expect(put2.data.monthly_limit).toBe(1500);

        const list = await get(`/api/budget/limits/annual?year=${year}`);
        expect(list.data.every((l: any) => l.month === null)).toBe(true);
        const row = list.data.find((l: any) => l.category === 'Vacances');
        expect(row.monthly_limit).toBe(1500);
        // Sorted by category like the server.
        const categories = list.data.map((l: any) => l.category);
        expect([...categories].sort((a: string, b: string) => a.localeCompare(b))).toEqual(categories);

        // A monthly POST must never match the annual row of the same category.
        await mockRequest('POST', '/api/budget/limits', {
            category: 'Vacances', monthly_limit: 50, month, year,
        });
        const annualAfter = await get(`/api/budget/limits/annual?year=${year}`);
        expect(annualAfter.data.find((l: any) => l.category === 'Vacances').monthly_limit).toBe(1500);

        await mockRequest('DELETE', `/api/budget/limits/annual/${put.data.id}`);
        const after = await get(`/api/budget/limits/annual?year=${year}`);
        expect(after.data.some((l: any) => l.category === 'Vacances')).toBe(false);
        await expect(mockRequest('DELETE', `/api/budget/limits/annual/${put.data.id}`))
            .rejects.toThrow('Annual limit not found');
    });

    it('validates the PUT body like the server', async () => {
        await expect(mockRequest('PUT', '/api/budget/limits/annual', { category: '', annual_limit: 5, year }))
            .rejects.toThrow('category, annual_limit and an integer year are required');
        await expect(mockRequest('PUT', '/api/budget/limits/annual', { category: 'X', annual_limit: 5, year: 1.5 }))
            .rejects.toThrow('category, annual_limit and an integer year are required');
        await expect(get('/api/budget/limits/annual?year=abc'))
            .rejects.toThrow('year must be a number');
    });
});

describe('demo budget statistics (monthly series + annual)', () => {
    it('includes the recurring occurrences in the monthly totals', async () => {
        const res = await get(`/api/budget/statistics/monthly?year=${year}`);
        expect(res.data).toHaveLength(12);
        const current = res.data.find((m: any) => m.month === month);
        expect(current.recurringExpenses).toBeCloseTo(SEED_RECURRING_EXPENSES, 5);
        expect(current.recurringIncome).toBe(0);
        expect(current.totalExpenses).toBeCloseTo(SEED_ENTRY_EXPENSES + SEED_RECURRING_EXPENSES, 5);
        expect(current.totalIncome).toBeCloseTo(SEED_ENTRY_INCOME, 5);
        expect(current.balance).toBeCloseTo(current.totalIncome - current.totalExpenses, 5);
        // A month without one-off entries still carries the recurring series.
        const other = res.data.find((m: any) => m.month !== month);
        expect(other.totalExpenses).toBeCloseTo(SEED_RECURRING_EXPENSES, 5);
        expect(other.totalIncome).toBe(0);
    });

    it('aggregates the annual statistics from the 12 months', async () => {
        const monthly = await get(`/api/budget/statistics/monthly?year=${year}`);
        const res = await get(`/api/budget/statistics/annual?year=${year}`);
        expect(res.data.year).toBe(year);
        expect(res.data.totalExpenses).toBeCloseTo(
            monthly.data.reduce((s: number, m: any) => s + m.totalExpenses, 0), 5);
        expect(res.data.totalIncome).toBeCloseTo(
            monthly.data.reduce((s: number, m: any) => s + m.totalIncome, 0), 5);
        expect(res.data.balance).toBeCloseTo(res.data.totalIncome - res.data.totalExpenses, 5);
        expect(res.data.savingsRate).toBeCloseTo(res.data.balance / res.data.totalIncome, 5);
        expect(res.data.monthlyAverage).toBeCloseTo(res.data.balance / 12, 5);
        expect(res.data.bestMonth).not.toBeNull();
        expect(res.data.worstMonth).not.toBeNull();
        expect(res.data.previousYear).toHaveProperty('totalIncome');
        expect(res.data.previousYear).toHaveProperty('totalExpenses');
        expect(res.data.previousYear).toHaveProperty('balance');
        await expect(get('/api/budget/statistics/annual?year=abc'))
            .rejects.toThrow('year must be an integer between 1 and 9999');
        await expect(get('/api/budget/statistics/annual?year=10000'))
            .rejects.toThrow('year must be an integer between 1 and 9999');
    });
});

describe('demo GET /api/budget/recurring/schedule', () => {
    it('expands the seed series over a whole year, sorted, unpointed', async () => {
        const res = await get(`/api/budget/recurring/schedule?start_date=${year}-01-01&end_date=${year}-12-31`);
        expect(res.success).toBe(true);
        for (const id of ['rc1', 'rc2', 'rc3', 'rc4']) {
            expect(res.data.filter((o: any) => o.series_id === id)).toHaveLength(12);
        }
        expect(res.data.every((o: any) => o.is_pointed === false)).toBe(true);
        expect(res.data.every((o: any) => typeof o.occurrence_id === 'string' && o.occurrence_id.includes(':'))).toBe(true);
        const dates = res.data.map((o: any) => o.occurrence_date);
        expect([...dates].sort()).toEqual(dates);
        // start/end aliases work like the server.
        const alias = await get(`/api/budget/recurring/schedule?start=${year}-01-01&end=${year}-12-31`);
        expect(alias.data.length).toBe(res.data.length);
    });

    it('rejects invalid ranges like the server', async () => {
        await expect(get('/api/budget/recurring/schedule?start_date=2026-13-01&end_date=2026-12-31'))
            .rejects.toThrow('valid start_date and end_date are required');
        await expect(get(`/api/budget/recurring/schedule?start_date=${year}-12-31&end_date=${year}-01-01`))
            .rejects.toThrow('start_date must not be after end_date');
        await expect(get('/api/budget/recurring/schedule?start_date=2020-01-01&end_date=2030-01-01'))
            .rejects.toThrow('date range too large (5 years max)');
    });
});

describe('demo GET /api/budget/recurring registry mode', () => {
    it('returns one entry per series with next_occurrence, annual_committed, current_occurrence', async () => {
        const res = await get(`/api/budget/recurring?as_of=${today}`);
        expect(res.success).toBe(true);
        const rent = res.data.find((s: any) => s.id === 'rc1');
        expect(rent).toBeDefined();
        expect(rent.series_id).toBe('rc1');
        expect(rent.next_occurrence).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(rent.next_occurrence >= today).toBe(true);
        expect(rent.annual_committed).toBeCloseTo(950 * 12, 5);
        expect(rent.current_occurrence).not.toBeNull();
        expect(rent.current_occurrence.occurrence_date.slice(0, 7)).toBe(monthKey);
        expect(rent.current_occurrence.occurrence_id).toBe(`rc1:${rent.current_occurrence.occurrence_date}`);
        // Series level is_pointed stays false (the logs are not joined).
        expect(rent.is_pointed).toBe(false);
    });

    it('keeps the historical month view when month/year are given', async () => {
        const res = await get(`/api/budget/recurring?month=${month}&year=${year}`);
        expect(res.data.length).toBeGreaterThanOrEqual(4);
        expect(res.data.every((o: any) => String(o.occurrence_date).slice(0, 7) === monthKey)).toBe(true);
        expect(res.data.every((o: any) => typeof o.is_pointed === 'boolean')).toBe(true);
    });
});

describe('demo GET /api/budget/forecast', () => {
    it('month mode carries the opening balance and splits due/upcoming by as_of', async () => {
        const res = await get(`/api/budget/forecast?month=${month}&year=${year}&as_of=${today}`);
        expect(res.data).toHaveProperty('openingBalance');
        expect(res.data).toHaveProperty('oneTimeIncome');
        expect(res.data).toHaveProperty('oneTimeExpenses');
        expect(res.data).toHaveProperty('dueRecurringIncome');
        expect(res.data).toHaveProperty('dueRecurringExpenses');
        expect(res.data).toHaveProperty('upcomingRecurringIncome');
        expect(res.data).toHaveProperty('upcomingRecurringExpenses');
        expect(res.data).toHaveProperty('currentBalance');
        expect(res.data).toHaveProperty('forecastBalance');
        // Compatibility aliases for older clients.
        expect(res.data.income).toBe(res.data.oneTimeIncome);
        expect(res.data.pointedRecurring).toBe(res.data.dueRecurringExpenses);
        expect(res.data.unpointedRecurring).toBe(res.data.upcomingRecurringExpenses);
        // Seed one-off totals of the current month.
        expect(res.data.oneTimeIncome).toBeCloseTo(SEED_ENTRY_INCOME, 5);
        expect(res.data.oneTimeExpenses).toBeCloseTo(SEED_ENTRY_EXPENSES, 5);
        // Carry-forward: the recurring series run since January (no prior entries).
        expect(res.data.openingBalance).toBeCloseTo(-SEED_RECURRING_EXPENSES * (month - 1), 5);
        // Due + upcoming = every recurring occurrence of the month.
        expect(res.data.dueRecurringExpenses + res.data.upcomingRecurringExpenses)
            .toBeCloseTo(SEED_RECURRING_EXPENSES, 5);
        expect(res.data.forecastBalance).toBeCloseTo(
            res.data.currentBalance + res.data.upcomingRecurringIncome - res.data.upcomingRecurringExpenses, 5);
    });

    it('projection mode (?months=N) projects the N following months', async () => {
        const res = await get(`/api/budget/forecast?months=6&variable_months=6&as_of=${today}`);
        expect(res.data.horizon).toBe(6);
        expect(res.data.variable_months).toBe(6);
        expect(res.data.as_of).toBe(today);
        expect(typeof res.data.generated_at).toBe('string');
        expect(res.data.months).toHaveLength(6);
        expect(res.data.assumptions.variable_window_months).toBe(6);
        let cumulative = res.data.opening_balance;
        for (const m of res.data.months) {
            expect(m.month).toMatch(/^\d{4}-\d{2}$/);
            expect(m.projected_expenses).toBeCloseTo(m.recurring_expenses + m.estimated_variable, 5);
            expect(m.projected_income).toBeCloseTo(m.recurring_income + m.estimated_variable_income, 5);
            expect(m.monthly_balance).toBeCloseTo(m.projected_income - m.projected_expenses, 5);
            cumulative += m.monthly_balance;
            expect(m.cumulative_balance).toBeCloseTo(cumulative, 5);
        }
        // The seed series run every month; the one-off estimate averages the
        // last 6 real months (all seed entries sit in the current one).
        expect(res.data.months[0].recurring_expenses).toBeCloseTo(SEED_RECURRING_EXPENSES, 5);
        expect(res.data.months[0].estimated_variable).toBeCloseTo(SEED_ENTRY_EXPENSES / 6, 5);
        expect(res.data.months[0].estimated_variable_income).toBeCloseTo(SEED_ENTRY_INCOME / 6, 5);
    });

    it('validates the projection params like the server', async () => {
        await expect(get('/api/budget/forecast?months=0')).rejects.toThrow('months must be an integer between 1 and 24');
        await expect(get('/api/budget/forecast?months=25')).rejects.toThrow('months must be an integer between 1 and 24');
        await expect(get('/api/budget/forecast?months=6&variable_months=99'))
            .rejects.toThrow('variable_months must be an integer between 0 and 36');
        await expect(get('/api/budget/forecast?months=abc')).rejects.toThrow('months must be an integer between 1 and 24');
    });
});

describe('demo GET /api/budget/report (Explorer)', () => {
    it('resolves the this_year preset and fills every month', async () => {
        const res = await get(`/api/budget/report?range_preset=this_year&as_of=${today}&type=expenses&split=month&include_recurring=true`);
        expect(res.data.range.preset).toBe('this_year');
        expect(res.data.range.start_date).toBe(`${year}-01-01`);
        expect(res.data.range.end_date).toBe(`${year}-12-31`);
        expect(res.data.params).toEqual({
            type: 'expenses', split: 'month', include_recurring: true, categories: [], members: [],
        });
        expect(res.data.rows).toHaveLength(12);
        const current = res.data.rows.find((r: any) => r.key === monthKey);
        expect(current.total).toBeCloseTo(SEED_ENTRY_EXPENSES + SEED_RECURRING_EXPENSES, 5);
        expect(current.recurring_total).toBeCloseTo(SEED_RECURRING_EXPENSES, 5);
        expect(current.count).toBe(4 + 4); // 4 seed expense entries + 4 occurrences
        // average = total / count, rounded to 2 decimals like the server.
        expect(current.average).toBeCloseTo(Math.round((current.total / current.count) * 100) / 100, 5);
        expect(Array.isArray(current.categories)).toBe(true);
        expect(res.data.summary.total).toBeCloseTo(
            res.data.rows.reduce((s: number, r: any) => s + r.total, 0), 5);
        expect(res.data.summary.count).toBe(
            res.data.rows.reduce((s: number, r: any) => s + r.count, 0));
    });

    it('splits by category and filters repeated singular category params verbatim', async () => {
        const byCat = await get(`/api/budget/report?range_preset=this_year&as_of=${today}&type=expenses&split=category`);
        const logement = byCat.data.rows.find((r: any) => r.key === 'Logement');
        // Rent + Electricity, every month of the year, no one-off Logement entry.
        expect(logement.total).toBeCloseTo((950 + 110) * 12, 5);
        expect(logement.recurring_total).toBeCloseTo((950 + 110) * 12, 5);

        const filtered = await get(
            `/api/budget/report?range_preset=this_year&as_of=${today}&type=expenses&split=category&category=${encodeURIComponent('Logement')}`
        );
        expect(filtered.data.params.categories).toEqual(['Logement']);
        expect(filtered.data.rows.length).toBeGreaterThan(0);
        expect(filtered.data.rows.every((r: any) => r.key === 'Logement')).toBe(true);

        // The legacy comma-joined plural param still works.
        const legacy = await get(
            `/api/budget/report?range_preset=this_year&as_of=${today}&type=expenses&split=category&categories=Logement,Abonnements`
        );
        expect(legacy.data.params.categories).toEqual(['Logement', 'Abonnements']);
    });

    it('signs the net type as income − expenses', async () => {
        const res = await get(`/api/budget/report?range_preset=this_year&as_of=${today}&type=net&split=month`);
        const current = res.data.rows.find((r: any) => r.key === monthKey);
        expect(current.total).toBeCloseTo(SEED_ENTRY_INCOME - SEED_ENTRY_EXPENSES - SEED_RECURRING_EXPENSES, 5);
        expect(current.recurring_total).toBeCloseTo(-SEED_RECURRING_EXPENSES, 5);
    });

    it('supports custom ranges and rejects invalid params', async () => {
        const custom = await get(
            `/api/budget/report?range_preset=custom&start_date=${year}-01-01&end_date=${year}-03-31&as_of=${today}&type=expenses&split=month`
        );
        expect(custom.data.range).toEqual({ preset: 'custom', start_date: `${year}-01-01`, end_date: `${year}-03-31` });
        expect(custom.data.rows).toHaveLength(3);
        await expect(get('/api/budget/report?range_preset=bogus'))
            .rejects.toThrow('range_preset must be one of');
        await expect(get('/api/budget/report?range_preset=custom&as_of=' + today))
            .rejects.toThrow('range_preset (this_year, last_year, last_12_months) or start_date + end_date are required');
        await expect(get(`/api/budget/report?range_preset=this_year&as_of=${today}&type=bogus`))
            .rejects.toThrow('type must be one of');
        await expect(get(`/api/budget/report?range_preset=this_year&as_of=${today}&split=bogus`))
            .rejects.toThrow('split must be one of');
    });
});

describe('demo annual Kakeibo', () => {
    it('sums the year, month by month, with pillars and notes', async () => {
        const res = await get(`/api/kakeibo/annual?year=${year}`);
        expect(res.data.year).toBe(year);
        expect(res.data.monthly).toHaveLength(12);
        expect(res.data.byPillar).toHaveProperty('survival');
        expect(res.data.byPillar).toHaveProperty('wants');
        expect(res.data.byPillar).toHaveProperty('culture');
        expect(res.data.byPillar).toHaveProperty('extra');
        expect(Array.isArray(res.data.byCategory)).toBe(true);
        // realized = salaries + extra income − expenses (recurring included).
        const current = res.data.monthly.find((l: any) => l.month === month);
        expect(current.realized).toBeCloseTo(
            SEED_SALARY_INCOME + SEED_ENTRY_INCOME - SEED_ENTRY_EXPENSES - SEED_RECURRING_EXPENSES, 5);
        expect(res.data.realizedTotal).toBeCloseTo(
            res.data.monthly.reduce((s: number, l: any) => s + l.realized, 0), 5);
        expect(res.data.notes).toBeNull();

        // End-of-year notes round-trip (annual/0004), cleared with null.
        await mockRequest('PUT', '/api/kakeibo/annual/notes', { year, notes: 'Bilan de famille' });
        expect((await get(`/api/kakeibo/annual?year=${year}`)).data.notes).toBe('Bilan de famille');
        await mockRequest('PUT', '/api/kakeibo/annual/notes', { year, notes: null });
        expect((await get(`/api/kakeibo/annual?year=${year}`)).data.notes).toBeNull();
        await expect(mockRequest('PUT', '/api/kakeibo/annual/notes', { year }))
            .rejects.toThrow('notes is required (string, or null to clear)');
    });

    it('reads the per-month savings goals written by PUT /api/kakeibo/month', async () => {
        await mockRequest('PUT', '/api/kakeibo/month', { month, year, savings_goal: 500, notes: '' });
        const res = await get(`/api/kakeibo/annual?year=${year}`);
        expect(res.data.goalsTotal).toBe(500);
        expect(res.data.monthly.find((l: any) => l.month === month).savings_goal).toBe(500);
        expect(res.data.savingsGoalReached).toBe(res.data.realizedTotal >= 500);
        await expect(get('/api/kakeibo/annual?year=0'))
            .rejects.toThrow('year must be an integer between 1 and 9999');
    });
});

describe('demo recurring series mutations (reminder, pointing, creation)', () => {
    it('sets and clears the J-X reminder on its own endpoint', async () => {
        const put = await mockRequest<Wire>('PUT', '/api/budget/recurring/rc2/reminder', { reminder_days: 3 });
        expect(put.data.id).toBe('rc2');
        expect(put.data.reminder_days).toBe(3);
        expect(put.data.is_pointed).toBe(false);
        const cleared = await mockRequest<Wire>('PUT', '/api/budget/recurring/rc2/reminder', { reminder_days: null });
        expect(cleared.data.reminder_days).toBeNull();
        await expect(mockRequest('PUT', '/api/budget/recurring/rc2/reminder', {}))
            .rejects.toThrow('reminder_days is required (integer 0-365, or null to clear)');
        await expect(mockRequest('PUT', '/api/budget/recurring/rc2/reminder', { reminder_days: 400 }))
            .rejects.toThrow('reminder_days must be an integer between 0 and 365, or null');
        await expect(mockRequest('PUT', '/api/budget/recurring/nope/reminder', { reminder_days: 3 }))
            .rejects.toThrow('Recurring transaction not found');
    });

    it('points one occurrence and reads it back in the month view and the registry', async () => {
        const before = await get(`/api/budget/recurring?month=${month}&year=${year}`);
        const target = before.data.find((o: any) => o.series_id === 'rc3');
        expect(target).toBeDefined();
        await mockRequest('POST', '/api/budget/recurring/rc3/point', {
            occurrence_date: target.occurrence_date, is_pointed: true,
        });
        const after = await get(`/api/budget/recurring?month=${month}&year=${year}`);
        expect(after.data.find((o: any) => o.occurrence_id === target.occurrence_id).is_pointed).toBe(true);
        // Unpointing removes the mark again.
        await mockRequest('POST', '/api/budget/recurring/rc3/point', {
            occurrence_date: target.occurrence_date, is_pointed: false,
        });
        const reverted = await get(`/api/budget/recurring?month=${month}&year=${year}`);
        expect(reverted.data.find((o: any) => o.occurrence_id === target.occurrence_id).is_pointed).toBe(false);
        await expect(mockRequest('POST', '/api/budget/recurring/rc3/point', { occurrence_date: 'not-a-date', is_pointed: true }))
            .rejects.toThrow('valid occurrence_date is required');
        await expect(mockRequest('POST', '/api/budget/recurring/nope/point', { occurrence_date: today, is_pointed: true }))
            .rejects.toThrow('Recurring transaction not found');
    });

    it('derives debit_day from start_date at creation and expands the new series', async () => {
        const created = await mockRequest<Wire>('POST', '/api/budget/recurring', {
            label: 'Gym demo', amount: 30, category: 'Santé',
            start_date: `${year}-03-17`, recurrence_frequency: 'monthly', recurrence_interval: 1, is_expense: true,
        });
        expect(created.data.debit_day).toBe(17);
        expect(created.data.recurrence_frequency).toBe('monthly');
        const schedule = await get(`/api/budget/recurring/schedule?start_date=${year}-01-01&end_date=${year}-12-31`);
        const gym = schedule.data.filter((o: any) => o.series_id === created.data.id);
        expect(gym).toHaveLength(10); // March → December
        expect(gym.every((o: any) => String(o.occurrence_date).endsWith('-17'))).toBe(true);
        // The registry picks the new series up too.
        const registry = await get(`/api/budget/recurring?as_of=${today}`);
        expect(registry.data.some((s: any) => s.id === created.data.id)).toBe(true);
    });
});

describe('demo paperless status', () => {
    it('reports no Paperless configuration', async () => {
        const res = await get('/api/budget/paperless/status');
        expect(res.data).toEqual({ configured: false });
    });
});
