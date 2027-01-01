// In-browser mock backend for the static GitHub Pages demo. No network, no
// persistence: the store is recreated on every page load. It mirrors the shape
// of the real API responses ({ success, data }).
import { createSeed, type DemoStore } from './seed';
import { MEAL_TYPE_VALUES } from '@openfamily/shared';

let store: DemoStore = createSeed();

// Family-customizable category lists (mirrors /api/categories). Reset on reload,
// like everything else in the demo. Keep in sync with hooks/useCategories.ts.
let demoCategories: Record<'shopping' | 'recipe' | 'budget' | 'task', string[]> = {
    shopping: ['Alimentation', 'Bebe', 'Menage', 'Sante', 'Autre'],
    recipe: ['Entrée', 'Plat', 'Dessert', 'Snack'],
    budget: [
        'Logement', 'Alimentation', 'Transport', 'Santé', 'Loisirs',
        'Abonnements', 'Assurance', 'Enfants', 'Maison', 'Autre',
    ],
    task: ['Cuisine', 'Chambre', 'Salle de bain', 'Salon', 'Extérieur', 'École', 'Administratif', 'Autre'],
};
let demoCategoryColors: { budget: Record<string, string> } = { budget: {} };

type Json = Record<string, unknown>;

// The member's dashboard layout (mirrors /api/auth/dashboard-prefs). Reset on
// reload, like everything else. Without this route the fallback below answered
// an empty array and the dashboard crashed on `prefs.order`.
let demoDashboardPrefs: Json = { order: ['stats', 'agenda', 'tasks', 'meals', 'shopping', 'birthdays', 'pantry', 'planning', 'quick', 'notes'], hidden: ['quick'], agendaView: 'day' };

const ok = <T,>(data: T) => ({ success: true, data });
const uid = () =>
    (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : 'id-' + Math.random().toString(36).slice(2));

const stripQuery = (ep: string) => {
    const i = ep.indexOf('?');
    return i >= 0 ? ep.slice(0, i) : ep;
};
const queryParams = (ep: string): Record<string, string> => {
    const i = ep.indexOf('?');
    if (i < 0) return {};
    return Object.fromEntries(new URLSearchParams(ep.slice(i + 1)));
};
// Repeated params keep every value (GET /api/budget/report reads repeated
// singular `category` params as exact raw values, commas included).
const queryParamsMulti = (ep: string): Record<string, string[]> => {
    const i = ep.indexOf('?');
    if (i < 0) return {};
    const multi: Record<string, string[]> = {};
    for (const [key, value] of new URLSearchParams(ep.slice(i + 1))) {
        (multi[key] ??= []).push(value);
    }
    return multi;
};

const num = (v: unknown): number => {
    const n = typeof v === 'string' ? parseFloat(v) : (v as number);
    return Number.isFinite(n) ? (n as number) : 0;
};

function create(coll: keyof DemoStore, body: Json): Json {
    const item = { id: uid(), created_at: new Date().toISOString(), ...body };
    (store[coll] as Json[]).unshift(item);
    return item;
}
function update(coll: keyof DemoStore, id: string, body: Json): Json | null {
    const arr = store[coll] as Json[];
    const idx = arr.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    arr[idx] = { ...arr[idx], ...body };
    return arr[idx];
}
function remove(coll: keyof DemoStore, id: string): void {
    store[coll] = (store[coll] as Json[]).filter((x) => x.id !== id) as never;
}

// Dates are naive ISO strings ("YYYY-MM-DD…"): parse month/year textually to
// avoid UTC-vs-local shifts. Month is 1-based, like the API's `month` params.
const monthOf = (iso: string) => parseInt(iso.slice(5, 7), 10);
const yearOf = (iso: string) => parseInt(iso.slice(0, 4), 10);

const monthYearOf = (q: Record<string, string>) => {
    const now = new Date();
    return {
        month: q.month ? parseInt(q.month, 10) : now.getMonth() + 1,
        year: q.year ? parseInt(q.year, 10) : now.getFullYear(),
    };
};

const entriesForMonth = (month: number, year: number) =>
    (store.budgetEntries as Json[]).filter(
        (e) => monthOf(e.date as string) === month && yearOf(e.date as string) === year
    );

function dashboard() {
    const now = new Date();
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    const expenses = entriesForMonth(month, year).filter((e) => e.is_expense);
    const spentByCat: Record<string, number> = {};
    for (const e of expenses) spentByCat[e.category as string] = (spentByCat[e.category as string] || 0) + num(e.amount);
    // Like the server: only categories strictly OVER their limit for the current month.
    const budgetAlerts = (store.budgetLimits as Json[]).filter(
        (l) => num(l.month) === month && num(l.year) === year && (spentByCat[l.category as string] || 0) > num(l.monthly_limit)
    ).length;
    // Like the server: appointments starting within the next 7 days.
    const in7Days = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    return {
        upcomingAppointments: (store.appointments as Json[]).filter((a) => {
            const start = new Date(a.start_time as string);
            return start >= now && start <= in7Days;
        }).length,
        pendingTasks: (store.tasks as Json[]).filter((t) => !t.is_completed).length,
        shoppingItems: (store.shopping as Json[]).filter((s) => !s.is_checked).length,
        thisMonthExpenses: expenses.reduce((s, e) => s + num(e.amount), 0),
        budgetAlerts,
    };
}

// ── Rewards (gamified kids mode) ─────────────────────────────────────────────

const pad2 = (n: number) => String(n).padStart(2, '0');
const naiveNow = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

// Demo-only real-day completion log. The static demo does not attempt to
// reproduce the server's theoretical recurrence projection.
const saveDemoCompletion = (taskId: string, date: string, completed: boolean): Json | null => {
    const rows = store.taskCompletions as Json[];
    const index = rows.findIndex((row) => row.task_id === taskId && row.completed_date === date);
    if (!completed) {
        if (index >= 0) rows.splice(index, 1);
        return null;
    }
    const row = {
        task_id: taskId,
        user_id: 'demo-user',
        completed_date: date,
        created_at: index >= 0 ? rows[index].created_at : new Date().toISOString(),
    };
    if (index >= 0) rows[index] = row;
    else rows.unshift(row);
    return row;
};

const rewardTx = () => store.rewardTransactions as Json[];

// One 'earn' transaction per assigned member, like the server.
function awardTaskPoints(task: Json): void {
    const assigned = (task.assigned_to as string[]) || [];
    for (const memberId of assigned) {
        rewardTx().unshift({
            id: uid(), member_id: memberId, task_id: task.id, points: num(task.points),
            type: 'earn', note: task.title, created_at: naiveNow(),
        });
    }
}

// Consecutive-day streak ending today or yesterday (same rule as the server).
function computeStreak(days: Set<string>): number {
    const key = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const cursor = new Date();
    if (!days.has(key(cursor))) {
        cursor.setDate(cursor.getDate() - 1);
        if (!days.has(key(cursor))) return 0;
    }
    let streak = 0;
    while (days.has(key(cursor))) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
}

function rewardsSummary() {
    const pointsValue = num((store.rewardSettings as Json).points_value) || 0.1;
    const tasks = store.tasks as Json[];
    const members = (store.familyMembers as Json[]).map((m) => {
        const txs = rewardTx().filter((t) => t.member_id === m.id);
        const balance = txs.reduce((s, t) => s + num(t.points), 0);
        const pending = tasks.filter(
            (t) => t.pending_approval && ((t.assigned_to as string[]) || []).includes(m.id as string)
        ).length;
        const days = new Set<string>();
        for (const t of txs) if (t.type === 'earn') days.add((t.created_at as string).slice(0, 10));
        for (const t of tasks) {
            if (t.is_completed && t.completed_at && ((t.assigned_to as string[]) || []).includes(m.id as string)) {
                days.add((t.completed_at as string).slice(0, 10));
            }
        }
        return {
            id: m.id, name: m.name, color: m.color, role: m.role,
            linked_user_id: (m.linked_user_id as string) ?? null,
            balance,
            currency_value: Math.round(balance * pointsValue * 100) / 100,
            pending_count: pending,
            streak: computeStreak(days),
            has_activity: txs.length > 0,
        };
    });
    const membersById = new Map((store.familyMembers as Json[]).map((m) => [m.id, m]));
    const pendingTasks = tasks.filter((t) => t.pending_approval).map((t) => ({
        id: t.id, title: t.title, points: num(t.points),
        assigned_to_members: ((t.assigned_to as string[]) || [])
            .map((mid) => membersById.get(mid))
            .filter(Boolean)
            .map((m) => ({ id: (m as Json).id, name: (m as Json).name, color: (m as Json).color })),
    }));
    return { points_value: pointsValue, currency: (store.user.currency as string) || 'EUR', members, pending_tasks: pendingTasks };
}

function taskStats() {
    const tasks = store.tasks as Json[];
    const total = tasks.length;
    const completed = tasks.filter((t) => t.is_completed).length;
    const pending = total - completed;
    const byPriority = { Haute: 0, Moyenne: 0, Basse: 0 } as Record<string, number>;
    for (const t of tasks) if (t.priority) byPriority[t.priority as string] = (byPriority[t.priority as string] || 0) + 1;
    return { total, completed, pending, completionRate: total ? Math.round((completed / total) * 100) : 0, byPriority };
}

// ── Recurring budget series (demo mirror of server/src/lib/budgetRecurrence.ts) ──
// Seed rows are legacy monthly series (debit_day only, no start_date): like the
// migration that anchors existing rows, they are anchored on January of the
// current year, on their debit day. Series created through the demo UI carry
// their own start_date / frequency / interval / until.
const DEMO_FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'];

const isoDay = (d: Date): string =>
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;

/** Strict 'YYYY-MM-DD' parse (UTC), like the server's parseDateOnly. */
const parseDay = (value: unknown): Date | null => {
    const raw = String(value ?? '').slice(0, 10);
    const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return isoDay(date) === raw ? date : null;
};

const monthRange = (year: number, month: number) => ({
    start: `${year}-${pad2(month)}-01`,
    end: `${year}-${pad2(month)}-${pad2(new Date(year, month, 0).getDate())}`,
});

const shiftMonth = (year: number, month: number, delta: number) => {
    const target = year * 12 + (month - 1) + delta;
    return { year: Math.floor(target / 12), month: (target % 12) + 1 };
};

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Server-shaped view of one store series row (mirrors mapRecurringTransaction). */
function demoSeries(r: Json): Json {
    const now = new Date();
    const debitDay = Math.min(Math.max(num(r.debit_day) || 1, 1), 31);
    const rawStart = parseDay(r.start_date);
    const start = rawStart ?? new Date(Date.UTC(now.getFullYear(), 0, Math.min(debitDay, 28)));
    const until = parseDay(r.recurrence_until);
    const rawFrequency = typeof r.recurrence_frequency === 'string' ? r.recurrence_frequency : 'monthly';
    const rawInterval = num(r.recurrence_interval);
    return {
        ...r,
        id: String(r.id),
        amount: num(r.amount),
        debit_day: debitDay,
        start_date: isoDay(start),
        recurrence_frequency: DEMO_FREQUENCIES.includes(rawFrequency) ? rawFrequency : 'monthly',
        recurrence_interval: Number.isInteger(rawInterval) && rawInterval >= 1 && rawInterval <= 365 ? rawInterval : 1,
        recurrence_until: until ? isoDay(until) : null,
        is_active: r.is_active !== false,
        is_expense: r.is_expense === undefined ? true : Boolean(r.is_expense),
        reminder_days: r.reminder_days === undefined || r.reminder_days === null ? null : num(r.reminder_days),
    };
}

/** One occurrence date of a series at the given index (same rules as the server). */
function occurrenceDateAt(series: Json, index: number): Date {
    const base = parseDay(series.start_date)!;
    const frequency = String(series.recurrence_frequency);
    const interval = num(series.recurrence_interval);
    if (index === 0) return base;
    if (frequency === 'daily' || frequency === 'weekly') {
        const step = frequency === 'weekly' ? interval * 7 : interval;
        const date = new Date(base.getTime());
        date.setUTCDate(date.getUTCDate() + index * step);
        return date;
    }
    if (frequency === 'monthly') {
        // Money follows the last-day rule: a bill due on the 31st is paid on the
        // 30th or the 28th, anchored on debit_day like the server.
        const baseMonth = base.getUTCFullYear() * 12 + base.getUTCMonth();
        const target = baseMonth + index * interval;
        const year = Math.floor(target / 12);
        const month = target % 12;
        const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
        return new Date(Date.UTC(year, month, Math.min(num(series.debit_day), daysInMonth)));
    }
    const year = base.getUTCFullYear() + index * interval;
    const daysInMonth = new Date(Date.UTC(year, base.getUTCMonth() + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, base.getUTCMonth(), Math.min(base.getUTCDate(), daysInMonth)));
}

/** Demo mirror of expandRecurringTransactions over [startValue, endValue]. */
function expandSeries(seriesList: Json[], startValue: string, endValue: string): Json[] {
    const rangeStart = parseDay(startValue);
    const rangeEnd = parseDay(endValue);
    if (!rangeStart || !rangeEnd) return [];
    const occurrences: Json[] = [];
    for (const row of seriesList) {
        const series = demoSeries(row);
        const base = parseDay(String(series.start_date))!;
        const frequency = String(series.recurrence_frequency);
        const interval = num(series.recurrence_interval);
        // First index that can reach the range (same estimate as the server).
        let index = 0;
        if (rangeStart.getTime() > base.getTime()) {
            if (frequency === 'daily' || frequency === 'weekly') {
                const days = Math.floor((rangeStart.getTime() - base.getTime()) / 86400000);
                const step = frequency === 'weekly' ? interval * 7 : interval;
                index = Math.max(0, Math.floor(days / step) - 1);
            } else if (frequency === 'monthly') {
                const months = (rangeStart.getUTCFullYear() - base.getUTCFullYear()) * 12
                    + (rangeStart.getUTCMonth() - base.getUTCMonth());
                index = Math.max(0, Math.floor(months / interval) - 1);
            } else {
                const years = rangeStart.getUTCFullYear() - base.getUTCFullYear();
                index = Math.max(0, Math.floor(years / interval) - 1);
            }
        }
        for (let safety = 0; safety < 10000; safety += 1, index += 1) {
            const date = occurrenceDateAt(series, index);
            if (date.getTime() > rangeEnd.getTime()) break;
            const value = isoDay(date);
            if (series.recurrence_until && value > String(series.recurrence_until)) break;
            if (date.getTime() < rangeStart.getTime()) continue;
            occurrences.push({
                ...series,
                series_id: series.id,
                occurrence_id: `${series.id}:${value}`,
                occurrence_date: value,
            });
        }
    }
    return occurrences;
}

// Pointing status is tracked per occurrence date, like the server's
// recurring_expense_logs table (unique per series + occurrence_date). The
// seed's is_pointed flags are the baseline for the current month; other
// months start unpointed.
const recurringLogs = new Map<string, boolean>();
const logKey = (id: string, occurrenceDate: string) => `${id}:${occurrenceDate}`;

const pointedOccurrence = (row: Json, occurrenceDate: string): boolean => {
    const logged = recurringLogs.get(logKey(String(row.id), occurrenceDate));
    if (logged !== undefined) return logged;
    const now = new Date();
    const isCurrentMonth = occurrenceDate.slice(0, 7) === `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
    return isCurrentMonth && Boolean(row.is_pointed);
};

// One month of virtual occurrences, like GET /api/budget/recurring?month&year:
// active series, started, not past recurrence_until, expanded over the month.
function recurringForMonth(month: number, year: number): Json[] {
    const range = monthRange(year, month);
    return expandSeries((store.budgetRecurring as Json[]).filter((r) => r.is_active !== false), range.start, range.end)
        .map((occurrence): Json => ({
            ...occurrence,
            is_pointed: pointedOccurrence(occurrence, String(occurrence.occurrence_date)),
        }))
        .sort((a, b) => String(a.occurrence_date).localeCompare(String(b.occurrence_date))
            || String(a.label).localeCompare(String(b.label)));
}

// GET /api/budget/forecast?month&year (&as_of): the server carries forward every
// prior movement (openingBalance) and splits the month's recurring occurrences
// into due (occurrence_date <= as_of) and upcoming. Pointing no longer controls
// the balances — it is reconciliation only.
function budgetForecast(month: number, year: number, asOfValue: string) {
    const range = monthRange(year, month);
    const entries = entriesForMonth(month, year);
    const oneTimeIncome = entries.filter((e) => !e.is_expense).reduce((s, e) => s + num(e.amount), 0);
    const oneTimeExpenses = entries.filter((e) => e.is_expense).reduce((s, e) => s + num(e.amount), 0);

    // Carry-forward: one-off entries before the month plus the occurrences of
    // active series up to the day before it.
    const dayBefore = parseDay(range.start)!;
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const historicalEnd = isoDay(dayBefore);
    const activeSeries = (store.budgetRecurring as Json[]).filter((r) => r.is_active !== false);
    const earliestStart = activeSeries.reduce(
        (min, r) => {
            const start = String(demoSeries(r).start_date);
            return start < min ? start : min;
        },
        historicalEnd
    );
    let openingBalance = 0;
    for (const e of store.budgetEntries as Json[]) {
        if (String(e.date) < range.start) openingBalance += e.is_expense ? -num(e.amount) : num(e.amount);
    }
    if (historicalEnd >= earliestStart) {
        for (const o of expandSeries(activeSeries, earliestStart, historicalEnd)) {
            openingBalance += o.is_expense ? -num(o.amount) : num(o.amount);
        }
    }

    // The client sends its local date so "today" follows the family's timezone.
    const cutoff = asOfValue < range.start ? '' : asOfValue > range.end ? range.end : asOfValue;
    let dueRecurringIncome = 0;
    let dueRecurringExpenses = 0;
    let upcomingRecurringIncome = 0;
    let upcomingRecurringExpenses = 0;
    for (const occurrence of expandSeries(activeSeries, range.start, range.end)) {
        const amount = num(occurrence.amount);
        const due = Boolean(cutoff) && String(occurrence.occurrence_date) <= cutoff;
        if (occurrence.is_expense) {
            if (due) dueRecurringExpenses += amount;
            else upcomingRecurringExpenses += amount;
        } else if (due) dueRecurringIncome += amount;
        else upcomingRecurringIncome += amount;
    }

    const currentBalance = openingBalance + oneTimeIncome - oneTimeExpenses + dueRecurringIncome - dueRecurringExpenses;
    const forecastBalance = currentBalance + upcomingRecurringIncome - upcomingRecurringExpenses;
    return {
        openingBalance,
        oneTimeIncome,
        oneTimeExpenses,
        dueRecurringIncome,
        dueRecurringExpenses,
        upcomingRecurringIncome,
        upcomingRecurringExpenses,
        // Compatibility aliases for older clients.
        income: oneTimeIncome,
        pointedRecurring: dueRecurringExpenses,
        unpointedRecurring: upcomingRecurringExpenses,
        currentBalance,
        forecastBalance,
    };
}

// GET /api/budget/forecast?months=N&variable_months=M&as_of=... (feature 11):
// project the N months AFTER the as_of month; the one-off ("variable") part is
// estimated as the monthly average of the last variable_months real months.
function budgetForecastProjection(months: number, variableMonths: number, asOfValue: string) {
    const asOf = parseDay(asOfValue)!;
    const currentYear = asOf.getUTCFullYear();
    const currentMonth = asOf.getUTCMonth() + 1;
    const currentRange = monthRange(currentYear, currentMonth);
    const activeSeries = (store.budgetRecurring as Json[]).filter((r) => r.is_active !== false);

    // Opening balance: everything realized through the end of the current month.
    let opening = 0;
    for (const e of store.budgetEntries as Json[]) {
        if (String(e.date) <= currentRange.end) opening += e.is_expense ? -num(e.amount) : num(e.amount);
    }
    for (const row of activeSeries) {
        const start = String(demoSeries(row).start_date);
        if (start > currentRange.end) continue;
        for (const o of expandSeries([row], start, currentRange.end)) {
            opening += o.is_expense ? -num(o.amount) : num(o.amount);
        }
    }

    // Variable (one-off) estimate over the last variable_months real months,
    // ending with the current one.
    let estimatedVariable = 0;
    let estimatedVariableIncome = 0;
    if (variableMonths > 0) {
        const first = shiftMonth(currentYear, currentMonth, -(variableMonths - 1));
        const windowStart = monthRange(first.year, first.month).start;
        let expenses = 0;
        let income = 0;
        for (const e of store.budgetEntries as Json[]) {
            const date = String(e.date);
            if (date < windowStart || date > currentRange.end) continue;
            if (e.is_expense) expenses += num(e.amount);
            else income += num(e.amount);
        }
        estimatedVariable = expenses / variableMonths;
        estimatedVariableIncome = income / variableMonths;
    }

    // Horizon: the N months after the current one.
    const horizonLast = shiftMonth(currentYear, currentMonth, months);
    const horizonEnd = monthRange(horizonLast.year, horizonLast.month).end;
    const horizonSeries = activeSeries.filter((r) => String(demoSeries(r).start_date) <= horizonEnd);
    const horizon: Json[] = [];
    let cumulative = opening;
    for (let i = 1; i <= months; i += 1) {
        const { year, month } = shiftMonth(currentYear, currentMonth, i);
        const range = monthRange(year, month);
        let recurringExpenses = 0;
        let recurringIncome = 0;
        for (const o of expandSeries(horizonSeries, range.start, range.end)) {
            if (o.is_expense) recurringExpenses += num(o.amount);
            else recurringIncome += num(o.amount);
        }
        const projectedExpenses = recurringExpenses + estimatedVariable;
        const projectedIncome = recurringIncome + estimatedVariableIncome;
        const monthlyBalance = projectedIncome - projectedExpenses;
        cumulative += monthlyBalance;
        horizon.push({
            month: `${year}-${pad2(month)}`,
            recurring_expenses: recurringExpenses,
            recurring_income: recurringIncome,
            estimated_variable: estimatedVariable,
            estimated_variable_income: estimatedVariableIncome,
            projected_expenses: projectedExpenses,
            projected_income: projectedIncome,
            monthly_balance: monthlyBalance,
            cumulative_balance: cumulative,
        });
    }
    return {
        generated_at: new Date().toISOString(),
        as_of: asOfValue,
        horizon: months,
        variable_months: variableMonths,
        opening_balance: opening,
        months: horizon,
        assumptions: {
            base: 'balance realized through the end of the current month (entries + recurring occurrences)',
            variable_window_months: variableMonths,
            no_double_count: 'pointed recurring payments live in recurring_expense_logs, not budget_entries',
        },
    };
}

function budgetStatistics(month: number, year: number) {
    const entries = entriesForMonth(month, year);
    const totalExpenses = entries.filter((e) => e.is_expense).reduce((s, e) => s + num(e.amount), 0);
    const totalIncome = entries.filter((e) => !e.is_expense).reduce((s, e) => s + num(e.amount), 0);
    const byCatMap: Record<string, number> = {};
    for (const e of entries) if (e.is_expense) byCatMap[e.category as string] = (byCatMap[e.category as string] || 0) + num(e.amount);
    // Mirror the server: recurring debits show as one dedicated "Prélèvements"
    // slice in the category pie (not merged into their own categories).
    const recurringTotal = recurringForMonth(month, year).reduce((s, r) => s + num(r.amount), 0);
    if (recurringTotal > 0) byCatMap['Prélèvements'] = (byCatMap['Prélèvements'] || 0) + recurringTotal;
    const byCategory = Object.entries(byCatMap).map(([category, category_total]) => ({ category, category_total }));
    return { totalExpenses, totalIncome, balance: totalIncome - totalExpenses, byCategory };
}

// ── Kakeibo (mirrors server/src/routes/kakeibo.ts) ──────────────────────────
const KAKEIBO_PILLAR_BY_CATEGORY: Record<string, string> = {
    'Logement': 'survival', 'Alimentation': 'survival', 'Transport': 'survival',
    'Santé': 'survival', 'Assurance': 'survival', 'Enfants': 'survival',
    'Abonnements': 'wants', 'Maison': 'wants', 'Loisirs': 'culture',
    'Autre': 'extra', 'Prélèvements': 'survival',
};
const kakeiboState = { savingsGoal: 400, notes: '' as string };
const pillarFor = (cat: string) => KAKEIBO_PILLAR_BY_CATEGORY[cat] || 'wants';

function kakeiboSummary(month: number, year: number) {
    const members = store.familyMembers as Json[];
    const incomes = members
        .filter((m) => num(m.monthly_income) > 0)
        .map((m) => ({ id: m.id, name: m.name, color: m.color, monthly_income: num(m.monthly_income) }));
    const salaryIncome = incomes.reduce((s, m) => s + m.monthly_income, 0);
    const entries = entriesForMonth(month, year);
    const extraIncome = entries.filter((e) => !e.is_expense).reduce((s, e) => s + num(e.amount), 0);
    const totalIncome = salaryIncome + extraIncome;

    const spentByCategory: Record<string, number> = {};
    for (const e of entries) if (e.is_expense) spentByCategory[e.category as string] = (spentByCategory[e.category as string] || 0) + num(e.amount);
    for (const r of recurringForMonth(month, year)) {
        const c = (r.category as string) || 'Maison';
        spentByCategory[c] = (spentByCategory[c] || 0) + num(r.amount);
    }
    const byPillar: Record<string, number> = { survival: 0, wants: 0, culture: 0, extra: 0 };
    const byCategory = Object.entries(spentByCategory).map(([category, amount]) => {
        const pillar = pillarFor(category);
        byPillar[pillar] += amount;
        return { category, amount, pillar };
    }).sort((a, b) => b.amount - a.amount);
    const totalExpenses = Object.values(spentByCategory).reduce((s, v) => s + v, 0);

    const savingsGoal = kakeiboState.savingsGoal;
    const availableToSpend = totalIncome - savingsGoal;
    const actualSavings = totalIncome - totalExpenses;
    return {
        month, year, incomes, salaryIncome, extraIncome, totalIncome,
        savingsGoal, availableToSpend, totalExpenses, actualSavings,
        savingsGoalReached: actualSavings >= savingsGoal, byPillar, byCategory,
        notes: kakeiboState.notes || null,
    };
}

// The 12-month series of a year, mirroring the server's getMonthlySeries:
// one-off entries grouped by month plus the virtual recurring occurrences
// bucketed by month (same series filter as everywhere: active, started, not
// past recurrence_until). Shared by /statistics/monthly and /statistics/annual
// so the annual totals are exactly the sum of the 12 months it returns.
function budgetMonthlySeries(year: number) {
    const activeSeries = (store.budgetRecurring as Json[]).filter((r) => r.is_active !== false);
    return Array.from({ length: 12 }, (_, i) => {
        const month = i + 1;
        const range = monthRange(year, month);
        const entries = entriesForMonth(month, year);
        const entryExpenses = entries.filter((e) => e.is_expense).reduce((s, e) => s + num(e.amount), 0);
        const entryIncome = entries.filter((e) => !e.is_expense).reduce((s, e) => s + num(e.amount), 0);
        let recurringExpenses = 0;
        let recurringIncome = 0;
        for (const o of expandSeries(activeSeries, range.start, range.end)) {
            if (o.is_expense) recurringExpenses += num(o.amount);
            else recurringIncome += num(o.amount);
        }
        const totalExpenses = entryExpenses + recurringExpenses;
        const totalIncome = entryIncome + recurringIncome;
        return {
            month,
            totalExpenses,
            totalIncome,
            recurringExpenses,
            recurringIncome,
            balance: totalIncome - totalExpenses,
        };
    });
}

// GET /api/budget/statistics/annual?year=YYYY (feature 1, read-only).
function budgetAnnualStatistics(year: number) {
    const monthly = budgetMonthlySeries(year);
    const totalExpenses = monthly.reduce((s, m) => s + m.totalExpenses, 0);
    const totalIncome = monthly.reduce((s, m) => s + m.totalIncome, 0);
    const balance = totalIncome - totalExpenses;
    const hasActivity = totalExpenses !== 0 || totalIncome !== 0;
    const best = hasActivity ? monthly.reduce((a, b) => (b.balance > a.balance ? b : a)) : null;
    const worst = hasActivity ? monthly.reduce((a, b) => (b.balance < a.balance ? b : a)) : null;
    // Year 1 has no previous year: report zeros instead (like the server).
    let previousYearIncome = 0;
    let previousYearExpenses = 0;
    if (year > 1) {
        const previous = budgetMonthlySeries(year - 1);
        previousYearIncome = previous.reduce((s, m) => s + m.totalIncome, 0);
        previousYearExpenses = previous.reduce((s, m) => s + m.totalExpenses, 0);
    }
    return {
        year,
        totalIncome,
        totalExpenses,
        balance,
        savingsRate: totalIncome > 0 ? balance / totalIncome : 0,
        monthlyAverage: balance / 12,
        bestMonth: best ? { month: best.month, balance: best.balance } : null,
        worstMonth: worst ? { month: worst.month, balance: worst.balance } : null,
        previousYear: {
            totalIncome: previousYearIncome,
            totalExpenses: previousYearExpenses,
            balance: previousYearIncome - previousYearExpenses,
        },
    };
}

// GET /api/budget/recurring/schedule (feature 2): virtual occurrences over any
// range, never materialised. is_pointed is always false here (the pointing logs
// are not joined), like the server.
function budgetRecurringSchedule(startValue: string, endValue: string): Json[] {
    const activeSeries = (store.budgetRecurring as Json[]).filter((r) => {
        if (r.is_active === false) return false;
        const series = demoSeries(r);
        return String(series.start_date) <= endValue
            && (series.recurrence_until === null || String(series.recurrence_until) >= startValue);
    });
    return expandSeries(activeSeries, startValue, endValue)
        .map((occurrence): Json => ({ ...occurrence, is_pointed: false, linked_calendar_event_id: null }))
        .sort((a, b) => String(a.occurrence_date).localeCompare(String(b.occurrence_date))
            || String(a.label).localeCompare(String(b.label)));
}

// GET /api/budget/recurring WITHOUT month/year: the registry mode — one entry
// per series (active or ended) with next_occurrence, annual_committed and the
// current month's current_occurrence used for pointing.
function budgetRecurringRegistry(asOfValue: string): Json[] {
    const asOf = parseDay(asOfValue)!;
    const currentRange = monthRange(asOf.getUTCFullYear(), asOf.getUTCMonth() + 1);
    const farEnd = isoDay(new Date(asOf.getTime() + 5 * 366 * 86400000));
    const committedYear = asOf.getUTCFullYear();

    const series = (store.budgetRecurring as Json[])
        .map((r) => demoSeries(r))
        .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date))
            || String(a.label).localeCompare(String(b.label)));

    // One expansion for the whole registry year, like the server.
    const committedBySeries = new Map<string, number>();
    for (const o of expandSeries(series.filter((s) => s.is_active), `${committedYear}-01-01`, `${committedYear}-12-31`)) {
        if (!o.is_expense) continue;
        const id = String(o.series_id);
        committedBySeries.set(id, (committedBySeries.get(id) ?? 0) + num(o.amount));
    }

    return series.map((s) => {
        const next = s.is_active ? expandSeries([s], asOfValue, farEnd)[0] ?? null : null;
        const monthOccurrences = s.is_active ? expandSeries([s], currentRange.start, currentRange.end) : [];
        const current = monthOccurrences.find((o) => String(o.occurrence_date) >= asOfValue)
            ?? monthOccurrences[monthOccurrences.length - 1]
            ?? null;
        return {
            ...s,
            is_pointed: false,
            linked_calendar_event_id: null,
            series_id: s.id,
            next_occurrence: next ? String(next.occurrence_date) : null,
            annual_committed: round2(committedBySeries.get(String(s.id)) ?? 0),
            current_occurrence: current
                ? {
                    occurrence_id: String(current.occurrence_id),
                    occurrence_date: String(current.occurrence_date),
                    is_pointed: pointedOccurrence(s, String(current.occurrence_date)),
                    pointed_at: null,
                }
                : null,
        };
    });
}

// Mirrors the server's mapBudgetLimit: monthly_limit as a number, month kept
// NULL for annual rows (never coerced to 0), year as a number.
const mapDemoLimit = (l: Json): Json => ({
    ...l,
    monthly_limit: num(l.monthly_limit),
    month: l.month === null || l.month === undefined ? null : num(l.month),
    year: num(l.year),
});

// GET /api/budget/report (feature 10, "Explorateur"): ad-hoc read-only report
// over one-off entries and virtual recurring occurrences. Mirrors the server:
// presets resolved against as_of, signed amounts (net = income − expenses),
// month split fills empty months, member split keys the unassigned (and every
// recurring occurrence) on null.
const REPORT_PRESETS = ['this_year', 'last_year', 'last_12_months', 'custom'];
const REPORT_TYPES = ['expenses', 'income', 'net'];
const REPORT_SPLITS = ['month', 'category', 'member'];

function budgetReport(q: Record<string, string>, qMulti: Record<string, string[]>): Json {
    const preset = q.range_preset;
    if (preset !== undefined && !REPORT_PRESETS.includes(preset)) {
        throw new Error(`range_preset must be one of ${REPORT_PRESETS.join(', ')}`);
    }
    const asOfValue = parseDay(q.as_of) ? String(q.as_of).slice(0, 10) : naiveNow().slice(0, 10);
    const asOf = parseDay(asOfValue)!;
    const asOfYear = asOf.getUTCFullYear();
    const asOfMonth = asOf.getUTCMonth() + 1;

    let rangeStart: string;
    let rangeEnd: string;
    if (preset === 'this_year') {
        rangeStart = `${asOfYear}-01-01`;
        rangeEnd = `${asOfYear}-12-31`;
    } else if (preset === 'last_year') {
        rangeStart = `${asOfYear - 1}-01-01`;
        rangeEnd = `${asOfYear - 1}-12-31`;
    } else if (preset === 'last_12_months') {
        const first = shiftMonth(asOfYear, asOfMonth, -11);
        rangeStart = monthRange(first.year, first.month).start;
        rangeEnd = monthRange(asOfYear, asOfMonth).end;
    } else {
        const start = parseDay(q.start_date);
        const end = parseDay(q.end_date);
        if (!start || !end) {
            throw new Error('range_preset (this_year, last_year, last_12_months) or start_date + end_date are required');
        }
        rangeStart = isoDay(start);
        rangeEnd = isoDay(end);
    }
    if (rangeStart > rangeEnd) throw new Error('start_date must not be after end_date');
    if ((parseDay(rangeEnd)!.getTime() - parseDay(rangeStart)!.getTime()) / 86400000 > 5 * 366) {
        throw new Error('date range too large (5 years max)');
    }

    const type = q.type ?? 'expenses';
    if (!REPORT_TYPES.includes(type)) throw new Error(`type must be one of ${REPORT_TYPES.join(', ')}`);
    const split = q.split ?? 'month';
    if (!REPORT_SPLITS.includes(split)) throw new Error(`split must be one of ${REPORT_SPLITS.join(', ')}`);
    const includeRecurring = q.include_recurring === undefined
        ? true
        : !(q.include_recurring === 'false' || q.include_recurring === '0');
    // Legacy comma-joined `categories` (trimmed) + repeated singular `category`
    // params (exact raw values, commas preserved).
    const categories = [...new Set([
        ...(q.categories ?? '').split(',').map((c) => c.trim()).filter(Boolean),
        ...(qMulti.category ?? []),
    ])];
    const members = (q.members ?? '').split(',').map((m) => m.trim()).filter(Boolean);

    // One-off entries, same filter semantics as GET /entries.
    const entries = (store.budgetEntries as Json[]).filter((e) => {
        const date = String(e.date);
        if (date < rangeStart || date > rangeEnd) return false;
        if (type === 'expenses' && !e.is_expense) return false;
        if (type === 'income' && e.is_expense) return false;
        if (categories.length > 0 && !categories.includes(String(e.category))) return false;
        if (members.length > 0 && !members.includes(String(e.assigned_to))) return false;
        return true;
    });

    // Virtual recurring occurrences over the range (same series filter as the
    // statistics routes). The members filter does not apply: an occurrence has
    // no assigned member.
    let occurrences: Json[] = [];
    if (includeRecurring) {
        const series = (store.budgetRecurring as Json[])
            .map((r) => demoSeries(r))
            .filter((s) => s.is_active
                && (type === 'expenses' ? s.is_expense : type === 'income' ? !s.is_expense : true)
                && (categories.length === 0 || categories.includes(String(s.category)))
                && String(s.start_date) <= rangeEnd
                && (s.recurrence_until === null || String(s.recurrence_until) >= rangeStart));
        occurrences = expandSeries(series, rangeStart, rangeEnd);
    }

    // Bucketing. Signed amount: expenses and income count positive in their own
    // type; net = income − expenses.
    const signed = (amount: number, isExpense: boolean) => (type === 'net' ? (isExpense ? -amount : amount) : amount);
    interface Bucket { total: number; count: number; recurring_total: number; categories: Map<string, number>; }
    const emptyBucket = (): Bucket => ({ total: 0, count: 0, recurring_total: 0, categories: new Map() });
    const buckets = new Map<string | null, Bucket>();
    const bucketFor = (key: string | null): Bucket => {
        let bucket = buckets.get(key);
        if (!bucket) {
            bucket = emptyBucket();
            buckets.set(key, bucket);
        }
        return bucket;
    };
    const keyOf = (dateValue: unknown, category: unknown, assignedTo: unknown): string | null => {
        if (split === 'month') return String(dateValue).slice(0, 7);
        if (split === 'category') return String(category ?? '');
        return assignedTo ? String(assignedTo) : null;
    };
    for (const e of entries) {
        const bucket = bucketFor(keyOf(e.date, e.category, e.assigned_to));
        const value = signed(num(e.amount), Boolean(e.is_expense));
        const category = String(e.category);
        bucket.total += value;
        bucket.categories.set(category, (bucket.categories.get(category) ?? 0) + value);
        bucket.count += 1;
    }
    for (const o of occurrences) {
        const bucket = bucketFor(keyOf(o.occurrence_date, o.category, null));
        const value = signed(num(o.amount), Boolean(o.is_expense));
        const category = String(o.category ?? '');
        bucket.total += value;
        bucket.categories.set(category, (bucket.categories.get(category) ?? 0) + value);
        bucket.count += 1;
        bucket.recurring_total += value;
    }

    const memberNames = new Map((store.familyMembers as Json[]).map((m) => [String(m.id), String(m.name)]));
    const toRow = (key: string | null, bucket: Bucket) => ({
        key,
        label: split === 'member' ? (key === null ? null : memberNames.get(key) ?? null) : key,
        total: round2(bucket.total),
        count: bucket.count,
        average: bucket.count > 0 ? round2(bucket.total / bucket.count) : 0,
        recurring_total: round2(bucket.recurring_total),
        categories: [...bucket.categories.entries()]
            .map(([category, total]) => ({ category, total: round2(total) }))
            .sort((a, b) => Math.abs(b.total) - Math.abs(a.total)
                || (a.category < b.category ? -1 : a.category > b.category ? 1 : 0)),
    });

    let rows: Array<ReturnType<typeof toRow>>;
    if (split === 'month') {
        // Every month of the range, empty ones included (chart-ready).
        const first = parseDay(rangeStart)!;
        const months: string[] = [];
        let cursor = { year: first.getUTCFullYear(), month: first.getUTCMonth() + 1 };
        while (`${cursor.year}-${pad2(cursor.month)}` <= rangeEnd.slice(0, 7)) {
            months.push(`${cursor.year}-${pad2(cursor.month)}`);
            cursor = shiftMonth(cursor.year, cursor.month, 1);
            if (months.length > 62) break; // the range is capped at 5 years anyway
        }
        rows = months.map((monthKey) => toRow(monthKey, buckets.get(monthKey) ?? emptyBucket()));
    } else {
        rows = [...buckets.entries()]
            .sort((a, b) => b[1].total - a[1].total)
            .map(([key, bucket]) => toRow(key, bucket));
    }

    const summary = {
        total: round2(rows.reduce((sum, row) => sum + row.total, 0)),
        count: rows.reduce((sum, row) => sum + row.count, 0),
        average: 0,
        recurring_total: round2(rows.reduce((sum, row) => sum + row.recurring_total, 0)),
    };
    summary.average = summary.count > 0 ? round2(summary.total / summary.count) : 0;

    return {
        range: { preset: preset ?? 'custom', start_date: rangeStart, end_date: rangeEnd },
        params: { type, split, include_recurring: includeRecurring, categories, members },
        summary,
        rows,
    };
}

// Per-month savings goals and end-of-year notes (annual/0004), in memory like
// everything else in the demo. The monthly view keeps its single kakeiboState;
// the annual view reads the per-month goals written by PUT /api/kakeibo/month.
const kakeiboMonthGoals = new Map<string, number>(); // key `${year}:${month}`
const kakeiboAnnualNotes = new Map<number, string | null>();

// GET /api/kakeibo/annual?year=YYYY (feature 5).
function kakeiboAnnualSummary(year: number) {
    const salaryIncome = (store.familyMembers as Json[]).reduce((s, m) => s + num(m.monthly_income), 0);
    const yearStart = `${year}-01-01`;
    const yearEnd = `${year}-12-31`;
    // Same series filter as the monthly view: active expense series, started,
    // not past recurrence_until.
    const series = (store.budgetRecurring as Json[])
        .map((r) => demoSeries(r))
        .filter((s) => s.is_active && s.is_expense
            && String(s.start_date) <= yearEnd
            && (s.recurrence_until === null || String(s.recurrence_until) >= yearStart));
    const occurrences = expandSeries(series, yearStart, yearEnd);

    const months = Array.from({ length: 12 }, (_, i) => ({
        month: i + 1,
        extraIncome: 0,
        expenses: 0,
        byCategory: new Map<string, number>(),
    }));
    const yearByCategory = new Map<string, number>();
    for (const e of store.budgetEntries as Json[]) {
        const date = String(e.date);
        if (date < yearStart || date > yearEnd) continue;
        const bucket = months[monthOf(date) - 1];
        const amount = num(e.amount);
        if (e.is_expense) {
            bucket.expenses += amount;
            const category = String(e.category);
            bucket.byCategory.set(category, (bucket.byCategory.get(category) ?? 0) + amount);
            yearByCategory.set(category, (yearByCategory.get(category) ?? 0) + amount);
        } else {
            bucket.extraIncome += amount;
        }
    }
    for (const o of occurrences) {
        const bucket = months[monthOf(String(o.occurrence_date)) - 1];
        const amount = num(o.amount);
        bucket.expenses += amount;
        const category = String(o.category);
        bucket.byCategory.set(category, (bucket.byCategory.get(category) ?? 0) + amount);
        yearByCategory.set(category, (yearByCategory.get(category) ?? 0) + amount);
    }

    const goalByMonth = new Map<number, number>();
    for (let month = 1; month <= 12; month += 1) {
        const goal = kakeiboMonthGoals.get(`${year}:${month}`);
        if (goal !== undefined) goalByMonth.set(month, goal);
    }
    const goalsTotal = [...goalByMonth.values()].reduce((s, v) => s + v, 0);

    // Pillars over the whole year.
    const byPillar: Record<string, number> = { survival: 0, wants: 0, culture: 0, extra: 0 };
    const byCategory = [...yearByCategory.entries()].map(([category, amount]) => {
        const pillar = pillarFor(category);
        byPillar[pillar] += amount;
        return { category, amount, pillar };
    }).sort((a, b) => b.amount - a.amount);

    const monthly = months.map((m) => ({
        month: m.month,
        savings_goal: goalByMonth.get(m.month) ?? 0,
        realized: salaryIncome + m.extraIncome - m.expenses,
    }));
    const realizedTotal = monthly.reduce((s, m) => s + m.realized, 0);

    return {
        year,
        goalsTotal,
        realizedTotal,
        savingsGoalReached: realizedTotal >= goalsTotal,
        byPillar,
        byCategory,
        monthly,
        notes: kakeiboAnnualNotes.get(year) ?? null,
    };
}

// Simplified in-browser mirror of POST /api/meals/generate. The production
// seed and pool rules live in server/src/lib/mealGenerator.ts; this demo uses
// a small deterministic string hash so the static page can exercise the same
// visible guarantees without a server or Node's crypto module.
const DEMO_MEAL_CATEGORY_ALIASES: Record<string, string[]> = {
    'Petit-déjeuner': ['Petit-déjeuner'],
    'Déjeuner': ['Déjeuner', 'Dîner', 'Plat', 'Entrée'],
    'Dîner': ['Déjeuner', 'Dîner', 'Plat', 'Entrée'],
    'Snack': ['Snack', 'Goûter'],
    'Dessert': ['Dessert'],
};
const DEMO_MEAL_TAG_ALIASES: Record<string, string[]> = {
    'Petit-déjeuner': ['petit-dejeuner', 'petit dejeuner', 'breakfast', 'brunch', 'desayuno', 'early'],
    'Déjeuner': ['dejeuner', 'diner', 'lunch', 'dinner', 'plat', 'entree', 'main', 'almuerzo', 'comida'],
    'Dîner': ['dejeuner', 'diner', 'lunch', 'dinner', 'plat', 'entree', 'main', 'cena', 'jantar'],
    'Snack': ['snack', 'gouter', 'collation', 'encas', 'merienda', 'lanche'],
    'Dessert': ['dessert', 'patisserie', 'sucre', 'cake', 'cookie', 'postre', 'sobremesa'],
};
const demoFold = (value: unknown): string => String(value ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[\s_\-]+/g, ' ');
const demoHash = (value: string): string => {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
};

function generateDemoMeals(body: Json): Json {
    const week = body.week;
    const requested = Array.isArray(body.types) ? body.types : [];
    if (typeof week !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(week)
        || !Number.isFinite(Date.parse(`${week}T00:00:00Z`))
        || new Date(`${week}T00:00:00Z`).toISOString().slice(0, 10) !== week
        || requested.length === 0
        || !requested.every((type) => typeof type === 'string' && (MEAL_TYPE_VALUES as readonly string[]).includes(type))
        || new Set(requested).size !== requested.length
        || typeof body.replace !== 'boolean') {
        throw new Error('invalid_generate_request');
    }
    const types = MEAL_TYPE_VALUES.filter((type) => requested.includes(type));
    const replace = body.replace as boolean;
    const start = new Date(`${week}T00:00:00Z`);
    const days = Array.from({ length: 7 }, (_, index) =>
        new Date(start.getTime() + index * 86400000).toISOString().slice(0, 10));
    const recipes = store.recipes as Json[];
    const mealPlans = store.mealPlans as Json[];
    const effective = new Set(demoCategories.recipe.map(demoFold));

    // Plan every type before the first write: an error never leaves a partial week.
    const plans = types.map((mealType) => {
        const categories = new Set(DEMO_MEAL_CATEGORY_ALIASES[mealType].map(demoFold).filter((category) => effective.has(category)));
        let pool = recipes.filter((recipe) => categories.has(demoFold(recipe.category)));
        let source = 'categories';
        if (pool.length === 0) {
            const tags = new Set(DEMO_MEAL_TAG_ALIASES[mealType].map(demoFold));
            pool = recipes.filter((recipe) => Array.isArray(recipe.tags)
                && recipe.tags.some((tag) => tags.has(demoFold(tag))));
            source = pool.length > 0 ? 'tags' : 'empty';
        }
        pool = [...pool].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const seed = `demo-v1|${week}|${types.join('|')}|${pool.map((recipe) => recipe.id).join('|')}`;
        const ranked = [...pool].sort((a, b) =>
            demoHash(`${seed}|${mealType}|${a.id}`).localeCompare(demoHash(`${seed}|${mealType}|${b.id}`))
            || String(a.id).localeCompare(String(b.id)));
        const existing = mealPlans.filter((meal) => meal.meal_type === mealType
            && typeof meal.date === 'string' && days.includes(meal.date));
        const assignments: Array<{ date: string; meal_type: string; recipe_id: string }> = [];
        const unfilled: Array<{ date: string; meal_type: string }> = [];

        if (replace) {
            if (ranked.length < 7) throw new Error('pool_too_small');
            days.forEach((date, index) => assignments.push({ date, meal_type: mealType, recipe_id: String(ranked[index].id) }));
        } else {
            const occupied = new Set(existing.map((meal) => meal.date));
            const missing = days.filter((date) => !occupied.has(date));
            if (missing.length > 0 && pool.length === 0) {
                missing.forEach((date) => unfilled.push({ date, meal_type: mealType }));
            } else {
                const used = new Set(existing.map((meal) => meal.recipe_id).filter(Boolean));
                const available = ranked.filter((recipe) => !used.has(recipe.id));
                const count = Math.min(missing.length, available.length);
                for (let index = 0; index < count; index += 1) {
                    assignments.push({ date: missing[index], meal_type: mealType, recipe_id: String(available[index].id) });
                }
                missing.slice(count).forEach((date) => unfilled.push({ date, meal_type: mealType }));
            }
        }
        return { mealType, source, size: pool.length, assignments, unfilled };
    });

    if (plans.every((plan) => plan.size === 0) && plans.some((plan) => plan.unfilled.length > 0)) {
        throw new Error('empty_pool');
    }

    const generated: Json[] = [];
    const unfilled = plans.flatMap((plan) => plan.unfilled);
    for (const plan of plans) {
        for (const assignment of plan.assignments) {
            const recipe = recipes.find((item) => item.id === assignment.recipe_id);
            const values = {
                ...assignment,
                custom_meal: null,
                notes: null,
                recipe: recipe ? { id: recipe.id, name: recipe.name } : null,
            };
            const existing = mealPlans.find((meal) => meal.date === assignment.date && meal.meal_type === assignment.meal_type);
            if (existing && replace) {
                const updated = update('mealPlans', String(existing.id), { ...values, notes: existing.notes ?? null });
                if (updated) generated.push(updated);
            } else if (!existing) {
                generated.push(create('mealPlans', values));
            } else {
                unfilled.push({ date: assignment.date, meal_type: assignment.meal_type });
            }
        }
    }
    return {
        week,
        end: days[days.length - 1],
        replace,
        generated,
        unfilled,
        pools: plans.map((plan) => ({ meal_type: plan.mealType, size: plan.size, source: plan.source })),
    };
}

async function route(method: string, path: string, q: Record<string, string>, qMulti: Record<string, string[]>, body: Json): Promise<unknown> {
    const seg = path.split('/').filter(Boolean); // e.g. ['api','tasks','123']
    const last = seg[seg.length - 1];

    // ── Auth ──────────────────────────────────────────────────────────────────
    if (path === '/api/auth/me') return ok({ user: store.user });
    // The demo has no identity provider: password sign-in only.
    if (path === '/api/auth/config') {
        return ok({ passwordLogin: true, passwordSignup: true, passwordReset: false, oidc: { enabled: false, name: null, signup: false } });
    }
    if (path === '/api/auth/logout-all') return ok({});
    if (path === '/api/auth/login' || path === '/api/auth/register' || path === '/api/auth/refresh' || path === '/api/invites/join' || path === '/api/invites/leave')
        return ok({ token: 'demo-token', user: store.user });
    if (path === '/api/auth/currency') { store.user = { ...store.user, currency: body.currency }; return ok({ user: store.user }); }
    if (path === '/api/auth/language') {
        if (!['fr', 'en', 'pt', 'ru', 'zh', 'es', 'ca', 'de'].includes(String(body.language))) throw new Error('Invalid language'); // mirrors the server's 400
        store.user = { ...store.user, language: body.language };
        return ok({ user: store.user });
    }
    if (path === '/api/auth/regional-preferences') {
        const raw = body.week_start_day;
        const day = raw === null || raw === '' || raw === undefined ? null : Number(raw);
        if (day !== null && (!Number.isInteger(day) || day < 1 || day > 7)) throw new Error('Invalid week_start_day'); // mirrors the server's 400
        store.user = { ...store.user, week_start_day: day };
        return ok({ user: store.user });
    }
    if (path === '/api/auth/profile') { store.user = { ...store.user, ...body }; return ok({ user: store.user }); }
    if (path === '/api/auth/modules') {
        if (method === 'PUT') {
            const list = Array.isArray(body.disabled_modules) ? (body.disabled_modules as string[]) : [];
            const cleaned = Array.from(new Set(list));
            store.user = { ...store.user, disabled_modules: cleaned };
            return ok({ disabled_modules: cleaned });
        }
        return ok({ disabled_modules: (store.user.disabled_modules as string[]) ?? [] });
    }
    if (path === '/api/auth/dashboard-prefs') {
        if (method === 'PUT') demoDashboardPrefs = { ...demoDashboardPrefs, ...body };
        return ok(demoDashboardPrefs);
    }

    // ── Categories (family-customizable lists) ───────────────────────────────
    if (path === '/api/categories') {
        if (method === 'PUT') {
            const mod = body.module as string;
            const list = Array.isArray(body.categories) ? (body.categories as string[]) : [];
            if ((mod === 'shopping' || mod === 'recipe' || mod === 'budget' || mod === 'task') && list.length > 0) {
                demoCategories = { ...demoCategories, [mod]: list.map((c) => String(c).trim()).filter(Boolean) };
            }
            if (mod === 'budget' && typeof body.colors === 'object' && body.colors !== null && !Array.isArray(body.colors)) {
                demoCategoryColors = {
                    budget: Object.fromEntries(
                        Object.entries(body.colors as Record<string, unknown>)
                            .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
                            .map(([name, color]) => [name, color.toLowerCase()]),
                    ),
                };
            }
            demoCategoryColors = {
                budget: Object.fromEntries(
                    Object.entries(demoCategoryColors.budget).filter(([name]) => demoCategories.budget.includes(name)),
                ),
            };
        }
        return ok({ categories: demoCategories, colors: demoCategoryColors });
    }

    // ── Dashboard ───────────────────────────────────────────────────────────
    if (path === '/api/dashboard') return ok(dashboard());

    // ── Shopping ──────────────────────────────────────────────────────────────
    if (path === '/api/shopping' && method === 'GET') return ok(store.shopping);
    if (path === '/api/shopping' && method === 'POST') return ok(create('shopping', { is_checked: false, store_id: null, ...body }));
    // Shopping stores (fonctionnalité 16) : onglets magasin.
    if (path === '/api/shopping/stores' && method === 'GET') {
        return ok((store.shoppingStores as Json[]).slice().sort((a, b) => num(a.position) - num(b.position)));
    }
    if (path === '/api/shopping/stores' && method === 'POST') {
        const position = (store.shoppingStores as Json[]).reduce((m, s) => Math.max(m, num(s.position)), 0) + 1;
        return ok(create('shoppingStores', { icon: '🛒', position, ...body }));
    }
    if (seg[1] === 'shopping' && seg[2] === 'stores' && seg.length === 4) {
        if (!(store.shoppingStores as Json[]).some((s) => s.id === seg[3])) return ok(null);
        if (method === 'PUT') return ok(update('shoppingStores', seg[3], body));
        if (method === 'DELETE') {
            // FK ON DELETE SET NULL : les articles retombent en Général.
            for (const it of store.shopping as Json[]) if (it.store_id === seg[3]) it.store_id = null;
            remove('shoppingStores', seg[3]);
            return ok({});
        }
    }
    if (path === '/api/shopping/templates' && method === 'GET') return ok(store.shoppingTemplates);
    if (path === '/api/shopping/templates' && method === 'POST') return ok(create('shoppingTemplates', body));
    if (path === '/api/shopping/checked/clear') { store.shopping = (store.shopping as Json[]).filter((s) => !s.is_checked) as never; return ok({}); }
    if (seg[1] === 'shopping' && seg[2] === 'templates' && seg[4] === 'apply') {
        const tpl = (store.shoppingTemplates as Json[]).find((t) => t.id === seg[3]);
        const items = (tpl?.items as Json[]) || [];
        for (const it of items) create('shopping', { is_checked: false, ...it });
        return ok({});
    }
    if (seg[1] === 'shopping' && seg[2] === 'templates' && method === 'DELETE') { remove('shoppingTemplates', seg[3]); return ok({}); }
    if (seg[1] === 'shopping' && seg.length === 3) {
        if (method === 'PUT') return ok(update('shopping', seg[2], body));
        if (method === 'DELETE') { remove('shopping', seg[2]); return ok({}); }
    }

    // ── Family ────────────────────────────────────────────────────────────────
    if (path === '/api/family' && method === 'GET') return ok(store.familyMembers);
    if (path === '/api/family' && method === 'POST') return ok(create('familyMembers', body));
    // Link a member profile to a user account (one profile per account, like the server).
    if (seg[1] === 'family' && seg.length === 4 && seg[3] === 'link' && method === 'PUT') {
        const targetUserId = (body.user_id as string) || null;
        if (targetUserId) {
            for (const m of store.familyMembers as Json[]) {
                if (m.linked_user_id === targetUserId && m.id !== seg[2]) m.linked_user_id = null;
            }
        }
        return ok(update('familyMembers', seg[2], { linked_user_id: targetUserId }));
    }
    if (seg[1] === 'family' && seg.length === 3) {
        if (method === 'PUT') return ok(update('familyMembers', seg[2], body));
        if (method === 'DELETE') { remove('familyMembers', seg[2]); return ok({}); }
    }

    // ── Tasks ─────────────────────────────────────────────────────────────────
    if (path === '/api/tasks' && method === 'GET') return ok(store.tasks);
    if (path === '/api/tasks' && method === 'POST') return ok(create('tasks', { is_completed: false, points: 0, pending_approval: false, ...body }));
    if (path === '/api/tasks/completions' && method === 'GET') {
        const from = q.from || naiveNow().slice(0, 10);
        const to = q.to || from;
        const recurring = (store.tasks as Json[]).filter(
            (task) => typeof task.frequency === 'string' && task.frequency !== 'Une fois'
        );
        const occurrences: Json[] = [];
        for (const task of recurring) {
            const due = typeof task.due_date === 'string' ? task.due_date.slice(0, 10) : '';
            // Static demo: current due day only, not the server's full projection.
            if (due && due >= from && due <= to) occurrences.push({ task_id: task.id, due_date: due });
        }
        const completions = (store.taskCompletions as Json[]).filter(
            (row) => String(row.completed_date).slice(0, 10) >= from && String(row.completed_date).slice(0, 10) <= to
        );
        return ok({
            from,
            to,
            timezone: typeof store.user.timezone === 'string'
                ? store.user.timezone
                : Intl.DateTimeFormat().resolvedOptions().timeZone,
            recurringTaskIds: recurring.map((task) => String(task.id)),
            completions,
            occurrences,
        });
    }
    if (path === '/api/tasks/statistics') return ok(taskStats());

    // ── Lists (module Listes, fonctionnalité 15) ─────────────────────────────
    const listCounts = (listId: string) => {
        const items = (store.listItems as Json[]).filter((x) => x.list_id === listId);
        return {
            total: items.length,
            unchecked: items.filter((x) => !x.checked).length,
            done: items.filter((x) => x.checked).length,
        };
    };
    if (path === '/api/lists' && method === 'GET') {
        return ok((store.lists as Json[]).map((l) => ({ ...l, counts: listCounts(String(l.id)) })));
    }
    if (path === '/api/lists' && method === 'POST') return ok({ ...create('lists', { icon: '📝', ...body }), counts: { total: 0, unchecked: 0, done: 0 } });
    if (seg[1] === 'lists' && seg.length === 3) {
        const list = (store.lists as Json[]).find((x) => x.id === seg[2]);
        if (!list) return ok(null);
        if (method === 'PUT') return ok({ ...update('lists', seg[2], body), counts: listCounts(seg[2]) });
        if (method === 'DELETE') {
            remove('lists', seg[2]);
            (store.listItems as Json[]).filter((x) => x.list_id === seg[2]).forEach((x) => remove('listItems', String(x.id)));
            return ok({});
        }
    }
    if (seg[1] === 'lists' && seg.length === 4 && seg[3] === 'items' && method === 'GET') {
        const list = (store.lists as Json[]).find((x) => x.id === seg[2]);
        if (!list) return ok(null);
        const items = (store.listItems as Json[])
            .filter((x) => x.list_id === seg[2])
            .sort((a, b) => num(a.position) - num(b.position));
        const byCat = new Map<string | null, { total: number; unchecked: number; firstPosition: number }>();
        for (const it of items) {
            const key = (it.category as string) ?? null;
            const c = byCat.get(key) ?? { total: 0, unchecked: 0, firstPosition: num(it.position) };
            c.total += 1;
            if (!it.checked) c.unchecked += 1;
            c.firstPosition = Math.min(c.firstPosition, num(it.position));
            byCat.set(key, c);
        }
        return ok({
            list: { ...list, counts: listCounts(seg[2]) },
            items,
            categories: [...byCat.entries()].map(([name, c]) => ({ name, ...c })),
        });
    }
    if (seg[1] === 'lists' && seg.length === 4 && seg[3] === 'items' && method === 'POST') {
        const items = (store.listItems as Json[]).filter((x) => x.list_id === seg[2]);
        const position = items.reduce((m, x) => Math.max(m, num(x.position)), 0) + 1;
        return ok(create('listItems', { list_id: seg[2], checked: false, position, ...body }));
    }
    if (seg[1] === 'lists' && seg.length === 4 && seg[3] === 'category') {
        if (method === 'PUT') {
            let updated = 0;
            for (const it of store.listItems as Json[]) {
                if (it.list_id === seg[2] && it.category === body.from) { it.category = body.to; updated += 1; }
            }
            return ok({ updated });
        }
        if (method === 'DELETE') {
            const name = q.name ?? (body.name as string | undefined);
            let updated = 0;
            for (const it of store.listItems as Json[]) {
                if (it.list_id === seg[2] && it.category === name) { it.category = null; updated += 1; }
            }
            return ok({ updated });
        }
    }
    if (seg[1] === 'items' && seg.length === 3) {
        if (method === 'PUT') {
            const checked = body.checked;
            const extra: Json = {};
            if (checked === true) { extra.checked_by = 'm-dad'; extra.checked_at = new Date().toISOString(); }
            if (checked === false) { extra.checked_by = null; extra.checked_at = null; }
            return ok(update('listItems', seg[2], { ...body, ...extra }));
        }
        if (method === 'DELETE') { remove('listItems', seg[2]); return ok({}); }
    }
    if (seg[1] === 'items' && seg.length === 4 && seg[3] === 'move' && method === 'PUT') {
        const direction = body.direction === 'down' ? 'down' : 'up';
        const item = (store.listItems as Json[]).find((x) => x.id === seg[2]);
        if (!item) return ok(null);
        // Swap position with the neighbour of the same list, category AND
        // checked state (same invariant as the server route).
        const siblings = (store.listItems as Json[])
            .filter((x) => x.list_id === item.list_id
                && (x.category ?? null) === (item.category ?? null)
                && Boolean(x.checked) === Boolean(item.checked))
            .sort((a, b) => num(a.position) - num(b.position));
        const idx = siblings.findIndex((x) => x.id === seg[2]);
        const j = direction === 'up' ? idx - 1 : idx + 1;
        if (idx < 0 || j < 0 || j >= siblings.length) return ok({ moved: false });
        const tmp = num(siblings[idx].position);
        siblings[idx].position = num(siblings[j].position);
        siblings[j].position = tmp;
        return ok({ moved: true });
    }

    if (seg[1] === 'tasks' && seg[3] === 'completions'
        && ((seg.length === 4 && method === 'POST') || (seg.length === 5 && method === 'DELETE'))) {
        const task = (store.tasks as Json[]).find((x) => x.id === seg[2]);
        if (!task || typeof task.frequency !== 'string' || task.frequency === 'Une fois') return ok(null);
        const date = method === 'POST' ? String(body.date || '') : seg[4];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= naiveNow().slice(0, 10)) return ok(null);
        if (method === 'POST') return ok(saveDemoCompletion(seg[2], date, true));
        saveDemoCompletion(seg[2], date, false);
        return ok({});
    }

    // Parent approval of a child-completed chore (the demo account is a parent).
    if (seg[1] === 'tasks' && seg.length === 4 && (seg[3] === 'approve' || seg[3] === 'reject') && method === 'POST') {
        const task = (store.tasks as Json[]).find((x) => x.id === seg[2]);
        if (!task) return ok(null);
        if (seg[3] === 'approve') {
            if (task.pending_approval && num(task.points) > 0) awardTaskPoints(task);
            return ok(update('tasks', seg[2], { pending_approval: false }));
        }
        saveDemoCompletion(seg[2], naiveNow().slice(0, 10), false);
        return ok(update('tasks', seg[2], { pending_approval: false, is_completed: false, completed_at: undefined }));
    }
    if (seg[1] === 'tasks' && seg.length === 3) {
        if (method === 'PUT') {
            const existing = (store.tasks as Json[]).find((x) => x.id === seg[2]);
            const wasCompleted = Boolean(existing?.is_completed);
            const updated = update('tasks', seg[2], body);
            if (updated && body.is_completed === true && !wasCompleted) {
                updated.completed_at = naiveNow();
                // The demo user is a parent → award immediately (false→true only).
                if (num(updated.points) > 0 && ((updated.assigned_to as string[]) || []).length > 0) {
                    awardTaskPoints(updated);
                }
            }
            if (updated && body.is_completed === false && wasCompleted) {
                // Reverse the current completion: drop its earn transactions.
                const since = (existing?.completed_at as string) || '';
                store.rewardTransactions = rewardTx().filter(
                    (t) => !(t.task_id === seg[2] && t.type === 'earn' && (t.created_at as string) >= since)
                ) as never;
                updated.pending_approval = false;
                updated.completed_at = undefined;
            }
            if (updated && typeof body.is_completed === 'boolean'
                && typeof updated.frequency === 'string' && updated.frequency !== 'Une fois') {
                saveDemoCompletion(seg[2], naiveNow().slice(0, 10), body.is_completed);
            }
            return ok(updated);
        }
        if (method === 'DELETE') {
            remove('tasks', seg[2]);
            store.taskCompletions = (store.taskCompletions as Json[]).filter((row) => row.task_id !== seg[2]);
            return ok({});
        }
    }

    // ── Rewards ─────────────────────────────────────────────────────────────────
    if (path === '/api/rewards/summary') return ok(rewardsSummary());
    if (path === '/api/rewards/transactions') {
        let list = rewardTx();
        if (q.member_id) list = list.filter((t) => t.member_id === q.member_id);
        return ok([...list].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 50));
    }
    if (path === '/api/rewards/adjust' && method === 'POST') {
        const item = { id: uid(), member_id: body.member_id, task_id: null, points: num(body.points), type: 'adjust', note: body.note || null, created_at: naiveNow() };
        rewardTx().unshift(item);
        return ok(item);
    }
    if (path === '/api/rewards/redeem' && method === 'POST') {
        const item = { id: uid(), member_id: body.member_id, task_id: null, points: -Math.abs(num(body.points)), type: 'redeem', note: body.note || null, created_at: naiveNow() };
        rewardTx().unshift(item);
        return ok(item);
    }
    if (path === '/api/rewards/settings' && method === 'GET') return ok({ points_value: num((store.rewardSettings as Json).points_value) || 0.1 });
    if (path === '/api/rewards/settings' && method === 'PUT') {
        store.rewardSettings = { points_value: num(body.points_value) };
        return ok({ points_value: num(body.points_value) });
    }
    // Savings goals (one active goal per member, like the server).
    if (path === '/api/rewards/goals' && method === 'GET') return ok(store.rewardGoals);
    if (path === '/api/rewards/goals' && method === 'POST') {
        const hasActive = (store.rewardGoals as Json[]).some((g) => g.member_id === body.member_id && g.status === 'active');
        if (hasActive) throw new Error('An active goal already exists for this member');
        return ok(create('rewardGoals', {
            member_id: body.member_id,
            title: String(body.title || '').trim(),
            emoji: body.emoji ? String(body.emoji).trim().slice(0, 16) : null,
            target_amount: Math.round(num(body.target_amount) * 100) / 100,
            status: 'active',
            achieved_at: null,
        }));
    }
    // Parent marks the goal achieved → auto-redeem the equivalent points, capped at the balance.
    if (seg[1] === 'rewards' && seg[2] === 'goals' && seg.length === 5 && seg[4] === 'achieve' && method === 'POST') {
        const goal = (store.rewardGoals as Json[]).find((g) => g.id === seg[3] && g.status === 'active');
        if (!goal) return ok(null);
        update('rewardGoals', seg[3], { status: 'achieved', achieved_at: naiveNow() });
        const pointsValue = num((store.rewardSettings as Json).points_value) || 0.1;
        const balance = rewardTx().filter((t) => t.member_id === goal.member_id).reduce((s, t) => s + num(t.points), 0);
        const redeemPoints = Math.min(Math.max(Math.round(num(goal.target_amount) / pointsValue), 0), Math.max(balance, 0));
        if (redeemPoints > 0) {
            rewardTx().unshift({
                id: uid(), member_id: goal.member_id, task_id: null, points: -redeemPoints,
                type: 'redeem', note: goal.emoji ? `${goal.emoji} ${goal.title}` : goal.title, created_at: naiveNow(),
            });
        }
        return ok({ ...goal, redeemed_points: redeemPoints });
    }
    if (seg[1] === 'rewards' && seg[2] === 'goals' && seg.length === 4) {
        if (method === 'PUT') return ok(update('rewardGoals', seg[3], {
            ...(body.title !== undefined ? { title: String(body.title || '').trim() } : {}),
            ...(body.emoji !== undefined ? { emoji: body.emoji ? String(body.emoji).trim().slice(0, 16) : null } : {}),
            ...(body.target_amount !== undefined ? { target_amount: Math.round(num(body.target_amount) * 100) / 100 } : {}),
        }));
        if (method === 'DELETE') { remove('rewardGoals', seg[3]); return ok({}); }
    }

    // ── Appointments / calendar ────────────────────────────────────────────────
    if (path === '/api/appointments' && method === 'GET') {
        let list = store.appointments as Json[];
        // Like the server, match any appointment OVERLAPPING the range:
        // COALESCE(end_time, start_time) >= start_date AND start_time <= end_date.
        // Timestamps are naive "YYYY-MM-DDTHH:mm:ss" strings, so plain string
        // comparison is correct.
        if (q.start_date) list = list.filter((a) => ((a.end_time as string) || (a.start_time as string)) >= q.start_date);
        if (q.end_date) list = list.filter((a) => (a.start_time as string) <= q.end_date);
        // Like the server: asked with a range, the list carries the birthdays
        // that fall in it, worked out from the dates of birth.
        if (q.start_date && q.end_date) {
            const from = q.start_date.slice(0, 10);
            const to = q.end_date.slice(0, 10);
            const birthdays: Json[] = [];
            for (const member of store.familyMembers as Json[]) {
                const born = typeof member.birthdate === 'string' ? member.birthdate.slice(0, 10) : '';
                if (!born) continue;
                const birthYear = Number(born.slice(0, 4));
                for (let year = Math.max(Number(from.slice(0, 4)), birthYear + 1); year <= Number(to.slice(0, 4)); year += 1) {
                    const day = `${year}-${born.slice(5)}`;
                    if (day < from || day > to) continue;
                    birthdays.push({
                        id: `birthday-${member.id}`,
                        occurrence_id: `birthday-${member.id}-${year}`,
                        kind: 'birthday',
                        title: `${member.name}'s birthday`,
                        start_time: `${day}T00:00:00`,
                        end_time: `${day}T23:59:00`,
                        is_all_day: true,
                        color: member.color,
                        family_member_ids: [member.id],
                        family_members_data: [{ id: member.id, name: member.name, color: member.color }],
                        reminder_minutes: [],
                        birthday: { member_id: member.id, name: member.name, age: year - birthYear, birth_date: born },
                    });
                }
            }
            if (birthdays.length > 0) {
                list = [...list, ...birthdays].sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
            }
        }
        return ok(list);
    }
    if (path === '/api/appointments' && method === 'POST') return ok(create('appointments', body));
    if (seg[1] === 'appointments' && seg.length === 3) {
        if (method === 'PUT') return ok(update('appointments', seg[2], body));
        if (method === 'DELETE') { remove('appointments', seg[2]); return ok({}); }
    }
    if (path === '/api/calendar/token' || path === '/api/calendar/token/reset') return ok({ token: 'demo-ical-token' });

    // ── Planning ────────────────────────────────────────────────────────────────
    // The server denormalises the participants into each entry; do the same here
    // or the week grid has colours and names to show for nobody.
    const withParticipants = (entry: Json): Json => {
        const byId = new Map((store.familyMembers as Json[]).map((m) => [m.id, m]));
        const ids = Array.isArray(entry.family_member_ids)
            ? (entry.family_member_ids as string[])
            : [entry.family_member_id as string];
        const people = ids.map((id) => byId.get(id)).filter(Boolean) as Json[];
        const primary = people[0];
        return {
            ...entry,
            family_member_id: primary?.id ?? entry.family_member_id,
            family_member_name: primary?.name ?? entry.family_member_name,
            family_member_color: primary?.color ?? entry.family_member_color,
            family_member_role: primary?.role ?? entry.family_member_role,
            participants: people.map((m) => ({ id: m.id, name: m.name, color: m.color, role: m.role })),
            participant_ids: people.map((m) => m.id),
            excluded_dates: (entry.excluded_dates as string[]) || [],
        };
    };

    if (path === '/api/planning' && method === 'GET') {
        return ok((store.planning as Json[]).map(withParticipants));
    }
    if (path === '/api/planning' && method === 'POST') {
        return ok(withParticipants(create('planning', body)));
    }
    if (path === '/api/planning/bulk') {
        const days = (body.day_of_week_list as number[]) || [];
        const created = days.map((d) => withParticipants(create('planning', { ...body, day_of_week: d })));
        return ok({ entries: created, created: created.length, updated: 0, conflicts: [] });
    }
    // Skipping one occurrence: /api/planning/:id/exceptions[/:date]
    if (seg[1] === 'planning' && seg[3] === 'exceptions') {
        const entry = (store.planning as Json[]).find((e) => e.id === seg[2]);
        if (!entry) return ok(null);
        const dates = new Set((entry.excluded_dates as string[]) || []);
        if (method === 'POST' && typeof body.date === 'string') dates.add(body.date);
        if (method === 'DELETE' && seg[4]) dates.delete(decodeURIComponent(seg[4]));
        entry.excluded_dates = [...dates].sort();
        return ok(withParticipants(entry));
    }
    if (seg[1] === 'planning' && seg.length === 3) {
        if (method === 'PUT') {
            const updated = update('planning', seg[2], body);
            return ok(updated ? withParticipants(updated) : null);
        }
        if (method === 'DELETE') { remove('planning', seg[2]); return ok({}); }
    }

    // ── Recipes ─────────────────────────────────────────────────────────────────
    if (path === '/api/recipes/import-url' && method === 'POST') {
        // Static demo: no server to fetch/parse the page (CORS would block it
        // anyway), so return a canned parsed recipe after a realistic delay.
        await new Promise((resolve) => setTimeout(resolve, 900));
        return ok({
            name: 'Ratatouille traditionnelle',
            category: 'Plat',
            description: 'La ratatouille provençale mijotée : des légumes du soleil fondants, parfumés au thym et à l\'huile d\'olive.',
            ingredients: [
                '2 aubergines',
                '3 courgettes',
                '2 poivrons (1 rouge, 1 jaune)',
                '4 tomates bien mûres',
                '2 oignons',
                '3 gousses d\'ail',
                '4 c. à soupe d\'huile d\'olive',
                '1 bouquet garni (thym, laurier)',
                'Sel et poivre du moulin',
            ],
            instructions: [
                'Laver et couper tous les légumes en dés réguliers.',
                'Faire revenir les oignons et l\'ail émincés dans l\'huile d\'olive.',
                'Ajouter les poivrons, puis les aubergines et les courgettes, et faire dorer 10 minutes.',
                'Incorporer les tomates concassées et le bouquet garni, saler et poivrer.',
                'Couvrir et laisser mijoter 45 minutes à feu doux en remuant de temps en temps.',
                'Rectifier l\'assaisonnement et servir bien chaud, ou tiède avec un filet d\'huile d\'olive.',
            ],
            prep_time: 25,
            cook_time: 55,
            servings: 6,
            difficulty: null,
            tags: ['provençal', 'légumes', 'été', 'végétarien'],
            image_url: null,
        });
    }
    if (path === '/api/recipes' && method === 'GET') return ok(store.recipes);
    if (path === '/api/recipes' && method === 'POST') return ok(create('recipes', body));
    if (seg[1] === 'recipes' && seg.length === 3) {
        if (method === 'PUT') return ok(update('recipes', seg[2], body));
        if (method === 'DELETE') { remove('recipes', seg[2]); return ok({}); }
    }

    // ── Meal plans ──────────────────────────────────────────────────────────────
    if (path === '/api/meals/generate' && method === 'POST') return ok(generateDemoMeals(body));
    if (path === '/api/meal-plans' && method === 'GET') {
        let list = store.mealPlans as Json[];
        if (q.start_date && q.end_date) {
            list = list.filter((mp) => (mp.date as string) >= q.start_date && (mp.date as string) <= q.end_date);
        }
        return ok(list);
    }
    if (path === '/api/meal-plans' && method === 'POST') {
        const recipe = (store.recipes as Json[]).find((r) => r.id === body.recipe_id);
        return ok(create('mealPlans', { ...body, recipe: recipe ? { id: recipe.id, name: recipe.name } : undefined }));
    }
    if (seg[1] === 'meal-plans' && seg.length === 3) {
        if (method === 'PUT') {
            const recipe = (store.recipes as Json[]).find((r) => r.id === body.recipe_id);
            return ok(update('mealPlans', seg[2], { ...body, recipe: recipe ? { id: recipe.id, name: recipe.name } : undefined }));
        }
        if (method === 'DELETE') { remove('mealPlans', seg[2]); return ok({}); }
    }

    // ── Budget ──────────────────────────────────────────────────────────────────
    // With ?months=N the forecast route projects the N following months
    // (feature 11); without it, the historical month mode is unchanged.
    if (path === '/api/budget/forecast') {
        const asOfValue = parseDay(q.as_of) ? String(q.as_of).slice(0, 10) : naiveNow().slice(0, 10);
        if (q.months !== undefined) {
            const months = Number(q.months);
            if (!Number.isInteger(months) || months < 1 || months > 24) {
                throw new Error('months must be an integer between 1 and 24'); // mirrors the server's 400
            }
            const variableMonths = q.variable_months === undefined ? 6 : Number(q.variable_months);
            if (!Number.isInteger(variableMonths) || variableMonths < 0 || variableMonths > 36) {
                throw new Error('variable_months must be an integer between 0 and 36'); // mirrors the server's 400
            }
            return ok(budgetForecastProjection(months, variableMonths, asOfValue));
        }
        const { month, year } = monthYearOf(q);
        return ok(budgetForecast(month, year, asOfValue));
    }
    if (path === '/api/budget/statistics') { const { month, year } = monthYearOf(q); return ok(budgetStatistics(month, year)); }
    if (path === '/api/budget/statistics/monthly') return ok(budgetMonthlySeries(monthYearOf(q).year));
    if (path === '/api/budget/statistics/annual') {
        const year = Number(q.year);
        if (!Number.isInteger(year) || year < 1 || year > 9999) {
            throw new Error('year must be an integer between 1 and 9999'); // mirrors the server's 400
        }
        return ok(budgetAnnualStatistics(year));
    }
    // Feature 10, "Explorateur": ad-hoc read-only report.
    if (path === '/api/budget/report') return ok(budgetReport(q, qMulti));
    // Feature 13: the demo has no Paperless configuration.
    if (path === '/api/budget/paperless/status') return ok({ configured: false });

    // ── Kakeibo ───────────────────────────────────────────────────────────────
    if (path === '/api/kakeibo') { const { month, year } = monthYearOf(q); return ok(kakeiboSummary(month, year)); }
    if (path === '/api/kakeibo/annual') {
        const year = Number(q.year);
        if (!Number.isInteger(year) || year < 1 || year > 9999) {
            throw new Error('year must be an integer between 1 and 9999'); // mirrors the server's 400
        }
        return ok(kakeiboAnnualSummary(year));
    }
    if (path === '/api/kakeibo/annual/notes' && method === 'PUT') {
        const year = Number(body.year);
        if (!Number.isInteger(year) || year < 1 || year > 9999) {
            throw new Error('year must be an integer between 1 and 9999'); // mirrors the server's 400
        }
        if (body.notes === undefined) throw new Error('notes is required (string, or null to clear)');
        const cleanNotes = body.notes === null
            ? null
            : typeof body.notes === 'string' ? body.notes.slice(0, 2000) : null;
        kakeiboAnnualNotes.set(year, cleanNotes);
        return ok({ year, notes: cleanNotes });
    }
    if (path === '/api/kakeibo/income' && method === 'PUT') {
        const incomes = (body.incomes || {}) as Record<string, number>;
        store.familyMembers = (store.familyMembers as Json[]).map((m) =>
            typeof m.id === 'string' && m.id in incomes ? { ...m, monthly_income: num(incomes[m.id]) } : m) as never;
        return ok({});
    }
    if (path === '/api/kakeibo/month' && method === 'PUT') {
        kakeiboState.savingsGoal = num(body.savings_goal);
        kakeiboState.notes = typeof body.notes === 'string' ? body.notes : '';
        // The annual view reads per-month goals (kakeibo_months on the server).
        const goalYear = num(body.year) || new Date().getFullYear();
        const goalMonth = num(body.month) || new Date().getMonth() + 1;
        kakeiboMonthGoals.set(`${goalYear}:${goalMonth}`, num(body.savings_goal));
        return ok({});
    }
    if (path === '/api/kakeibo/pillars') {
        const budget = demoCategories.budget;
        const mapping: Record<string, string> = {};
        for (const c of budget) mapping[c] = pillarFor(c);
        return ok({ pillars: ['survival', 'wants', 'culture', 'extra'], mapping });
    }
    if (path === '/api/budget/recurring' && method === 'GET') {
        // Registry mode: no month AND no year → one entry per series, like the
        // server. With month/year (both, or either one defaulted), the
        // historical month view below.
        if (q.month === undefined && q.year === undefined) {
            const asOfValue = parseDay(q.as_of) ? String(q.as_of).slice(0, 10) : naiveNow().slice(0, 10);
            return ok(budgetRecurringRegistry(asOfValue));
        }
        const { month, year } = monthYearOf(q);
        return ok(recurringForMonth(month, year));
    }
    if (path === '/api/budget/recurring/schedule' && method === 'GET') {
        const start = parseDay(q.start_date ?? q.start);
        const end = parseDay(q.end_date ?? q.end);
        if (!start || !end) throw new Error('valid start_date and end_date are required'); // mirrors the server's 400
        if (isoDay(start) > isoDay(end)) throw new Error('start_date must not be after end_date');
        if ((end.getTime() - start.getTime()) / 86400000 > 5 * 366) throw new Error('date range too large (5 years max)');
        return ok(budgetRecurringSchedule(isoDay(start), isoDay(end)));
    }
    if (path === '/api/budget/recurring' && method === 'POST') {
        // Like the server: debit_day is derived from start_date's day.
        const start = parseDay(body.start_date);
        const debitDay = start ? start.getUTCDate() : (num(body.debit_day) || 1);
        return ok(create('budgetRecurring', { is_active: true, is_pointed: false, ...body, debit_day: debitDay }));
    }
    if (seg[1] === 'budget' && seg[2] === 'recurring' && seg.length === 5 && seg[4] === 'reminder' && method === 'PUT') {
        // Feature 3, mechanism B: the budget reminder "J-X days" on its own endpoint.
        const raw = body.reminder_days;
        if (raw === undefined) throw new Error('reminder_days is required (integer 0-365, or null to clear)');
        let reminderDays: number | null = null;
        if (raw !== null) {
            const parsed = typeof raw === 'number' ? raw : Number(raw);
            if (!Number.isInteger(parsed) || parsed < 0 || parsed > 365) {
                throw new Error('reminder_days must be an integer between 0 and 365, or null'); // mirrors the server's 400
            }
            reminderDays = parsed;
        }
        const existing = (store.budgetRecurring as Json[]).find((r) => r.id === seg[3]);
        if (!existing) throw new Error('Recurring transaction not found'); // mirrors the server's 404
        const updated = update('budgetRecurring', seg[3], { reminder_days: reminderDays })!;
        return ok({ ...demoSeries(updated), is_pointed: false });
    }
    if (seg[1] === 'budget' && seg[2] === 'recurring' && seg[4] === 'point') {
        // Pointing is reconciliation only: one log entry per occurrence date.
        const occurrence = typeof body.occurrence_date === 'string' ? body.occurrence_date.slice(0, 10) : '';
        if (!parseDay(occurrence)) throw new Error('valid occurrence_date is required'); // mirrors the server's 400
        const item = (store.budgetRecurring as Json[]).find((r) => r.id === seg[3]);
        if (!item) throw new Error('Recurring transaction not found'); // mirrors the server's 404
        recurringLogs.set(logKey(seg[3], occurrence), Boolean(body.is_pointed));
        return ok({ ...item, is_pointed: Boolean(body.is_pointed) });
    }
    if (seg[1] === 'budget' && seg[2] === 'recurring' && seg.length === 4) {
        if (method === 'PUT') {
            // Like the server: debit_day follows start_date's day.
            const start = parseDay(body.start_date);
            const patch = start ? { ...body, debit_day: start.getUTCDate() } : body;
            return ok(update('budgetRecurring', seg[3], patch));
        }
        if (method === 'DELETE') { remove('budgetRecurring', seg[3]); return ok({}); }
    }
    if (path === '/api/budget/entries' && method === 'GET') {
        let list = store.budgetEntries as Json[];
        if (q.start_date) list = list.filter((e) => (e.date as string) >= q.start_date);
        if (q.end_date) list = list.filter((e) => (e.date as string) <= q.end_date);
        return ok(list);
    }
    if (path === '/api/budget/entries' && method === 'POST') return ok(create('budgetEntries', body));
    if (seg[1] === 'budget' && seg[2] === 'entries' && seg.length === 4) {
        if (method === 'PUT') return ok(update('budgetEntries', seg[3], body));
        if (method === 'DELETE') { remove('budgetEntries', seg[3]); return ok({}); }
    }
    if (path === '/api/budget/limits' && method === 'GET') {
        // scope=all (default) | monthly | annual, like the server: an additive
        // filter so clients can request one kind without guessing NULLs.
        const scope = q.scope ?? 'all';
        if (scope !== 'all' && scope !== 'monthly' && scope !== 'annual') {
            throw new Error('scope must be all, monthly or annual'); // mirrors the server's 400
        }
        let list = store.budgetLimits as Json[];
        if (scope === 'monthly') list = list.filter((l) => l.month !== null && l.month !== undefined);
        if (scope === 'annual') list = list.filter((l) => l.month === null || l.month === undefined);
        if (q.month) list = list.filter((l) => num(l.month) === parseInt(q.month, 10));
        if (q.year) list = list.filter((l) => num(l.year) === parseInt(q.year, 10));
        return ok(list.map(mapDemoLimit));
    }
    // Annual category limits (annual/0002): budget_limits rows with month = NULL.
    if (path === '/api/budget/limits/annual' && method === 'GET') {
        let list = (store.budgetLimits as Json[]).filter((l) => l.month === null || l.month === undefined);
        if (q.year !== undefined) {
            const parsedYear = Number(q.year);
            if (!Number.isFinite(parsedYear)) throw new Error('year must be a number'); // mirrors the server's 400
            list = list.filter((l) => num(l.year) === parsedYear);
        }
        return ok(list.map(mapDemoLimit)
            .sort((a, b) => String(a.category).localeCompare(String(b.category))));
    }
    if (path === '/api/budget/limits/annual' && method === 'PUT') {
        // Upsert the annual limit of a category for a year (month stays NULL).
        const category = typeof body.category === 'string' ? body.category.trim() : '';
        const limit = num(body.annual_limit);
        const year = Number(body.year);
        if (!category || !Number.isFinite(limit) || !Number.isInteger(year)) {
            throw new Error('category, annual_limit and an integer year are required'); // mirrors the server's 400
        }
        const existing = (store.budgetLimits as Json[]).find((l) => l.category === category
            && num(l.year) === year && (l.month === null || l.month === undefined));
        if (existing) {
            return ok(mapDemoLimit(update('budgetLimits', String(existing.id), { monthly_limit: limit })!));
        }
        return ok(mapDemoLimit(create('budgetLimits', {
            category: category.slice(0, 50),
            monthly_limit: limit,
            month: null,
            year,
        })));
    }
    if (seg[1] === 'budget' && seg[2] === 'limits' && seg[3] === 'annual' && seg.length === 5 && method === 'DELETE') {
        const target = (store.budgetLimits as Json[]).find((l) => l.id === seg[4]
            && (l.month === null || l.month === undefined));
        if (!target) throw new Error('Annual limit not found'); // mirrors the server's 404
        remove('budgetLimits', seg[4]);
        return ok({ message: 'Annual limit deleted' });
    }
    if (path === '/api/budget/limits' && method === 'POST') {
        // Monthly limit upsert on (category, month, year), like the server's
        // ON CONFLICT target — an annual row (month = null) is never matched.
        const existing = (store.budgetLimits as Json[]).find((l) => l.category === body.category
            && l.month !== null && l.month !== undefined
            && num(l.month) === num(body.month) && num(l.year) === num(body.year));
        if (existing) return ok(update('budgetLimits', existing.id as string, body));
        return ok(create('budgetLimits', body));
    }

    // ── AI assistant ────────────────────────────────────────────────────────────
    // The demo pretends a local Ollama is configured so the ✨ features show up.
    if (path === '/api/ai/settings' && method === 'GET') {
        return ok({ configured: true, enabled: true, provider: 'ollama', base_url: 'http://localhost:11434', model: 'llama3.1', has_api_key: false });
    }
    if (path === '/api/ai/settings' && method === 'PUT') {
        return ok({
            configured: true,
            enabled: body.enabled !== false,
            provider: (body.provider as string) || 'ollama',
            base_url: (body.base_url as string) ?? null,
            model: (body.model as string) || 'llama3.1',
            has_api_key: Boolean(body.api_key),
        });
    }
    if (path === '/api/ai/test' && method === 'POST') {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return { success: true, message: 'OK' };
    }
    if (path === '/api/ai/parse' && method === 'POST') {
        // Canned heuristic: no model runs in the browser — derive 2 plausible
        // proposals from the note so the review→confirm flow can be demoed.
        await new Promise((resolve) => setTimeout(resolve, 900));
        const text = String(body.text || '').trim();
        const firstWords = text.split(/\s+/).slice(0, 4).join(' ') || 'Lasagnes';
        const label = firstWords.charAt(0).toUpperCase() + firstWords.slice(1);
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const tomorrowIso = `${tomorrow.getFullYear()}-${pad2(tomorrow.getMonth() + 1)}-${pad2(tomorrow.getDate())}`;
        return ok({
            items: [
                { type: 'shopping_item', name: label, category: 'Alimentation', quantity: null, unit: null },
                { type: 'task', title: `Rappel : ${label}`, description: null, due_date: tomorrowIso, priority: 'Moyenne', frequency: 'Une fois', assigned_to: ['m-kid1'], member_names: ['Mia'] },
            ],
        });
    }
    if (path === '/api/ai/suggest-meals' && method === 'POST') {
        // Assign the seeded recipes round-robin to the week's dinner-less days.
        await new Promise((resolve) => setTimeout(resolve, 900));
        const weekStartIso = String(body.week_start || '').slice(0, 10);
        const weekStartDate = new Date(`${weekStartIso}T12:00:00`);
        const recipePool = store.recipes as Json[];
        if (Number.isNaN(weekStartDate.getTime()) || recipePool.length === 0) return ok({ proposals: [] });
        const plannedDinners = new Set(
            (store.mealPlans as Json[]).filter((mp) => mp.meal_type === 'Dîner').map((mp) => mp.date as string)
        );
        const proposals: Json[] = [];
        for (let i = 0; i < 7; i++) {
            const d = new Date(weekStartDate);
            d.setDate(d.getDate() + i);
            const iso = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
            if (plannedDinners.has(iso)) continue;
            const recipe = recipePool[proposals.length % recipePool.length];
            proposals.push({ date: iso, meal_type: 'Dîner', recipe_id: recipe.id, recipe_name: recipe.name });
        }
        return ok({ proposals });
    }

    // ── Integrations ────────────────────────────────────────────────────────────
    if (path === '/api/integrations' && method === 'GET') return ok(store.integrations);
    if (path === '/api/integrations/test') return { success: true, message: 'Connection successful (demo).' };
    if (path === '/api/integrations' && method === 'POST') return ok(create('integrations', { display_name: body.type, base_url: body.base_url, status: 'connected', last_synced_at: new Date().toISOString(), last_error: null, ...body }));
    if (seg[1] === 'integrations' && seg[3] === 'sync') return ok({});
    if (seg[1] === 'integrations' && seg.length === 3 && method === 'DELETE') { remove('integrations', seg[2]); return ok({}); }

    // ── Invites (read-only-ish in demo) ─────────────────────────────────────────
    if (path === '/api/invites/members') return ok([{ id: store.user.id, name: store.user.name, email: store.user.email, is_owner: true, role: 'parent' }]);
    if (path === '/api/invites/requests') return ok([]);
    if (path === '/api/invites/requests/mine') return ok(null);
    if (path === '/api/invites' && method === 'POST') return ok({ token: 'demo-invite-token' });
    if (seg[1] === 'invites') return ok({});

    // ── Family notes (fridge post-its) ──────────────────────────────────────────
    // ── Family wall (posts) ───────────────────────────────────────────────────
    if (path === '/api/posts/latest') return ok((store.posts as Json[])[0] ?? null);
    if (path === '/api/posts' && method === 'GET') return ok(store.posts);
    if (path === '/api/posts' && method === 'POST') {
        return ok(create('posts', {
            user_id: store.user.id, author_user_id: store.user.id, author_name: store.user.name, author_avatar: null,
            content: String(body.content || '').trim(), image_url: body.image_url ?? null, link_url: body.link_url ?? null,
            updated_at: new Date().toISOString(), seen_by: [], is_seen: true, is_own: true,
        }));
    }
    if (seg[1] === 'posts' && seg[2] && last === 'seen' && method === 'POST') {
        const post = (store.posts as Json[]).find((p) => p.id === seg[2]);
        if (post && !post.is_seen) {
            post.is_seen = true;
            post.seen_by = [...(post.seen_by as Json[]), { id: store.user.id, name: store.user.name, seen_at: new Date().toISOString() }];
        }
        return ok({});
    }
    if (seg[1] === 'posts' && seg[2]) {
        if (method === 'PUT') return ok(update('posts', seg[2], { ...body, updated_at: new Date().toISOString() }));
        if (method === 'DELETE') { remove('posts', seg[2]); return ok({}); }
    }

    if (path === '/api/notes' && method === 'GET') {
        // Like the server: drop expired notes, newest first (naive local strings
        // compare correctly as plain strings).
        const cutoff = naiveNow();
        const list = (store.notes as Json[]).filter((n) => !n.expires_at || (n.expires_at as string) > cutoff);
        return ok([...list].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))));
    }
    if (path === '/api/notes' && method === 'POST') {
        return ok(create('notes', {
            author_name: store.user.name,
            content: String(body.content || '').trim().slice(0, 500),
            color: body.color || 'yellow',
            expires_at: (body.expires_at as string) || null,
            created_at: naiveNow(),
        }));
    }
    if (seg[1] === 'notes' && seg.length === 3) {
        if (method === 'PUT') return ok(update('notes', seg[2], body));
        if (method === 'DELETE') { remove('notes', seg[2]); return ok({}); }
    }

    // ── Pantry ──────────────────────────────────────────────────────────────────
    if (path === '/api/pantry' && method === 'GET') {
        // Like the server: what is good for the shortest time first, no date last.
        return ok([...(store.pantry as Json[])].sort((a, b) =>
            String(a.expires_on ?? '9999').localeCompare(String(b.expires_on ?? '9999')) || String(a.name).localeCompare(String(b.name))));
    }
    if (path === '/api/pantry' && method === 'POST') {
        return ok(create('pantry', {
            name: String(body.name || '').trim(),
            quantity: body.quantity === null || body.quantity === undefined || body.quantity === '' ? null : String(body.quantity),
            unit: body.unit || null,
            location: body.location || 'cupboard',
            expires_on: body.expires_on || null,
            barcode: body.barcode || null,
            notes: null,
        }));
    }
    // The demo has no server to ask Open Food Facts: a barcode stays unknown.
    if (seg[1] === 'pantry' && seg[2] === 'lookup') throw new Error('unknown_barcode');
    if (seg[1] === 'pantry' && seg.length === 3) {
        if (method === 'PUT') return ok(update('pantry', seg[2], 'quantity' in body && body.quantity !== null ? { ...body, quantity: String(body.quantity) } : body));
        if (method === 'DELETE') { remove('pantry', seg[2]); return ok({}); }
    }

    // ── Notifications ───────────────────────────────────────────────────────────
    if (path === '/api/notifications' && method === 'GET') return ok(store.notifications);
    if (path === '/api/notifications/unread-count') return ok({ count: (store.notifications as Json[]).filter((n) => !n.is_read).length });
    if (path === '/api/notifications/vapid-public-key') return ok('');
    if (path === '/api/notifications/subscribe') return ok({});
    if (path === '/api/notifications/read-all') { store.notifications = (store.notifications as Json[]).map((n) => ({ ...n, is_read: true })) as never; return ok({}); }
    if (seg[1] === 'notifications' && last === 'read') { update('notifications', seg[2], { is_read: true }); return ok({}); }

    // ── Data export/import ──────────────────────────────────────────────────────
    if (path === '/api/data/export') {
        // Portable format 2.1: like the server, the monthly limits stay in the
        // `budget_limits` key (importable as-is by an official image) and the
        // annual rows (month = null) ride in `annual_budget_limits`, a key
        // older importers ignore.
        const limits = store.budgetLimits as Json[];
        const rest: Json = { ...store };
        delete rest.budgetLimits;
        return ok({
            ...rest,
            budget_limits: limits
                .filter((l) => l.month !== null && l.month !== undefined)
                .map(mapDemoLimit),
            annual_budget_limits: limits
                .filter((l) => l.month === null || l.month === undefined)
                .map(mapDemoLimit),
            format: 'openfamily-portable',
            version: '2.1',
            appVersion: 'demo',
            exportedAt: new Date().toISOString(),
            scope: 'family',
        });
    }
    if (path === '/api/data/import') return ok({ format: 'openfamily-portable', version: '2.1', imported: {} });

    // Fallback: empty success so the UI never crashes in the demo.
    return ok([]);
}

export async function mockRequest<T>(method: string, endpoint: string, body?: unknown): Promise<T> {
    const path = stripQuery(endpoint);
    const q = queryParams(endpoint);
    const qMulti = queryParamsMulti(endpoint);
    const result = await route(method.toUpperCase(), path, q, qMulti, (body as Json) || {});
    return result as T;
}
