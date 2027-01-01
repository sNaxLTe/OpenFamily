import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { coreMigrations } from '../src/migrations/registry';
import { annualMigrations } from '../src/migrations/annual';
import { validateRegistry } from '../src/migrations/runner';
import {
    checkBudgetReminders,
    deliverBudgetReminderOutbox,
    pruneBudgetReminderLog,
    reconcileExpiredPushLeases,
} from '../src/lib/budgetReminderScheduler';
import {
    PUSH_BACKOFF_BASE_MS,
    PUSH_BACKOFF_MAX_MS,
    PUSH_LEASE_MS,
    PUSH_MAX_ATTEMPTS,
    pushBackoffDelayMs,
    sendPushToUser,
    setPushSenderForTests,
    type PushPayload,
    type PushSendOutcome,
    type PushSubscriptionTarget,
} from '../src/lib/pushService';
import { addDays, dayInZone } from '../src/lib/timeZone';

// Delivery outbox of the budget reminders (migration annual/0012):
// - claim annual_reminder_log + delivery intent (annual_reminder_outbox) in ONE
//   transaction: a failure before COMMIT leaves neither, and the retry works;
// - in-app notification INSERT + outbox marking (sent + notification_id) in ONE
//   transaction: crash before commit => retry without a row, after commit => no
//   duplicate;
// - push tracked PER push_subscriptions.id (annual_reminder_push_outbox):
//   pending / sending (lease) / sent / failed, attempts, next_attempt_at
//   (deterministic backoff), last_error, boot reconciliation of expired leases;
// - recipients = the whole family, each in their own language; idempotence
//   across passes; purge by occurrence unchanged and cascading to the outbox;
// - legacy claims (pre-outbox) are NOT replayed blindly.
//
// Failure injection: PostgreSQL triggers that raise on the exact write under
// test (dropped in `finally`), and the setPushSenderForTests seam for push.

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
    await query("UPDATE users SET timezone = 'Europe/Paris' WHERE id = $1", [parent.user.id]);
});

afterEach(() => {
    setPushSenderForTests(null);
});

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const post = (path: string, body: unknown, token = parent.token) =>
    request(app).post(path).set(as(token)).send(body as object);
const put = (path: string, body: unknown, token = parent.token) =>
    request(app).put(path).set(as(token)).send(body as object);

const addRecurring = (body: unknown) => post('/api/budget/recurring', body);

/** Register a second account and make it a child of the parent's family. */
const makeChild = async (language = 'fr'): Promise<{ token: string; user: { id: string } }> => {
    const child = await registerWithPassword('child@example.org');
    await query(
        "UPDATE users SET family_owner_id = $1, role = 'enfant', language = $3 WHERE id = $2",
        [parent.user.id, child.user.id, language]
    );
    const login = await request(app)
        .post('/api/auth/login')
        .send({ email: 'child@example.org', password: 'correct-horse-1' });
    expect(login.status).toBe(200);
    return { token: login.body.data.token as string, user: child.user };
};

/** A push subscription; returns its push_subscriptions.id. */
const addSub = async (userId: string, tag: string): Promise<string> => {
    const res = await query(
        'INSERT INTO push_subscriptions (user_id, endpoint, keys) VALUES ($1, $2, $3::jsonb) RETURNING id',
        [userId, `https://push.test/${tag}`, JSON.stringify({ auth: 'a', p256dh: 'b' })]
    );
    return res.rows[0].id as string;
};

// Monthly series starting 2026-06-12 with reminder_days = 2: the reminder day
// is 2026-06-10 at 09:00 in Paris. DUE_NOW = 12:00 UTC = 14:00 in Paris → due.
const DUE_NOW = new Date('2026-06-10T12:00:00Z');

const setupSeries = async (label = 'Loyer') => {
    const series = (await addRecurring({
        label, amount: 800, category: 'Logement',
        start_date: '2026-06-12', recurrence_frequency: 'monthly',
    })).body.data;
    await put(`/api/budget/recurring/${series.id}/reminder`, { reminder_days: 2 });
    return series as { id: string };
};

const notificationCount = async (userId: string): Promise<number> =>
    (await query(
        "SELECT COUNT(*)::int AS n FROM notifications WHERE type = 'budget_reminder' AND user_id = $1",
        [userId]
    )).rows[0].n as number;

const claimRows = async () =>
    (await query(
        'SELECT recurring_expense_id, occurrence_date, reminder_days FROM annual_reminder_log ORDER BY occurrence_date'
    )).rows as Array<{ recurring_expense_id: string; occurrence_date: string; reminder_days: number }>;

const outboxRows = async () =>
    (await query(
        'SELECT id, user_id, status, notification_id, occurrence_date FROM annual_reminder_outbox ORDER BY created_at, id'
    )).rows as Array<{ id: string; user_id: string; status: string; notification_id: string | null; occurrence_date: string }>;

const pushRows = async () =>
    (await query(
        `SELECT id, outbox_id, subscription_id, status, attempts, next_attempt_at, lease_expires_at, last_error
         FROM annual_reminder_push_outbox ORDER BY created_at, id`
    )).rows as Array<{
        id: string; outbox_id: string; subscription_id: string; status: string;
        attempts: number; next_attempt_at: Date | null; lease_expires_at: Date | null; last_error: string | null;
    }>;

describe('migration annual/0012-budget-reminder-outbox', () => {
    it('validates in the combined registry, is recorded, and created the two outbox tables', async () => {
        expect(() => validateRegistry([...coreMigrations, ...annualMigrations])).not.toThrow();
        const ids = annualMigrations.map((m) => m.id);
        expect(ids).toContain('annual/0012-budget-reminder-outbox');
        expect(ids.indexOf('annual/0012-budget-reminder-outbox')).toBeGreaterThan(
            ids.indexOf('annual/0011-list-icons-extended')
        );
        expect(new Set(ids).size).toBe(ids.length);
        expect([...ids].sort()).toEqual(ids);
        const recorded = await query(
            "SELECT id FROM openfamily_schema_migrations WHERE id = 'annual/0012-budget-reminder-outbox'"
        );
        expect(recorded.rows.length).toBe(1);
        await expect(query('SELECT id FROM annual_reminder_outbox LIMIT 0')).resolves.toBeDefined();
        await expect(query('SELECT id FROM annual_reminder_push_outbox LIMIT 0')).resolves.toBeDefined();
        // The only direct FK to users is the recipient account of the outbox row.
        const fk = await query(
            `SELECT COUNT(*)::int AS n FROM pg_constraint
             WHERE conrelid = 'annual_reminder_outbox'::regclass AND confrelid = 'users'::regclass AND contype = 'f'`
        );
        expect(fk.rows[0].n).toBe(1);
    });
});

describe('claim + delivery intent in one transaction', () => {
    it('a failure before COMMIT leaves neither claim nor intent, and the retry delivers exactly once per account', async () => {
        const child = await makeChild();
        const series = await setupSeries();

        // Inject a failure on the outbox INSERT, inside the claim transaction.
        await query(
            `CREATE OR REPLACE FUNCTION test_fail_outbox_insert() RETURNS trigger AS $$
             BEGIN RAISE EXCEPTION 'injected outbox failure'; END; $$ LANGUAGE plpgsql`
        );
        await query(
            `CREATE TRIGGER test_fail_outbox BEFORE INSERT ON annual_reminder_outbox
             FOR EACH ROW EXECUTE FUNCTION test_fail_outbox_insert()`
        );
        try {
            await checkBudgetReminders(DUE_NOW);
            // The whole transaction rolled back: no claim, no intent, no notification.
            expect(await claimRows()).toEqual([]);
            expect(await outboxRows()).toEqual([]);
            expect(await notificationCount(parent.user.id)).toBe(0);
            expect(await notificationCount(child.user.id)).toBe(0);
        } finally {
            await query('DROP TRIGGER IF EXISTS test_fail_outbox ON annual_reminder_outbox');
            await query('DROP FUNCTION IF EXISTS test_fail_outbox_insert()');
        }

        // Retry after the "crash": claim + intent + delivery, exactly once per account.
        await checkBudgetReminders(DUE_NOW);
        expect(await claimRows()).toEqual([
            { recurring_expense_id: series.id, occurrence_date: '2026-06-12', reminder_days: 2 },
        ]);
        const outbox = await outboxRows();
        expect(outbox).toHaveLength(2);
        expect(outbox.map((r) => r.user_id).sort()).toEqual([parent.user.id, child.user.id].sort());
        expect(outbox.every((r) => r.status === 'sent' && r.notification_id !== null)).toBe(true);
        expect(await notificationCount(parent.user.id)).toBe(1);
        expect(await notificationCount(child.user.id)).toBe(1);

        // Further passes (overlapping ticks, reboot the same day): no duplicate.
        await checkBudgetReminders(DUE_NOW);
        await checkBudgetReminders(new Date(DUE_NOW.getTime() + 60 * 60 * 1000));
        expect(await notificationCount(parent.user.id)).toBe(1);
        expect(await notificationCount(child.user.id)).toBe(1);
        expect(await claimRows()).toHaveLength(1);
        expect(await outboxRows()).toHaveLength(2);
    });
});

describe('in-app notification inserted with its state in one transaction', () => {
    it('crash before commit => retry without a row; after commit => no duplicate on retry', async () => {
        const child = await makeChild();
        await setupSeries();

        // Inject a failure on the notification INSERT (budget reminders only).
        await query(
            `CREATE OR REPLACE FUNCTION test_fail_budget_notification() RETURNS trigger AS $$
             BEGIN RAISE EXCEPTION 'injected notification failure'; END; $$ LANGUAGE plpgsql`
        );
        await query(
            `CREATE TRIGGER test_fail_budget_notification BEFORE INSERT ON notifications
             FOR EACH ROW WHEN (NEW.type = 'budget_reminder')
             EXECUTE FUNCTION test_fail_budget_notification()`
        );
        try {
            await checkBudgetReminders(DUE_NOW);
            // Claim + intent committed; the notifications did not.
            expect(await claimRows()).toHaveLength(1);
            const pending = await outboxRows();
            expect(pending).toHaveLength(2);
            expect(pending.every((r) => r.status === 'pending' && r.notification_id === null)).toBe(true);
            expect(await notificationCount(parent.user.id)).toBe(0);
            expect(await notificationCount(child.user.id)).toBe(0);
            // Push follows the in-app delivery: nothing tracked yet.
            expect(await pushRows()).toEqual([]);
        } finally {
            await query('DROP TRIGGER IF EXISTS test_fail_budget_notification ON notifications');
            await query('DROP FUNCTION IF EXISTS test_fail_budget_notification()');
        }

        // Retry: exactly one notification per account, linked to its outbox row.
        await checkBudgetReminders(DUE_NOW);
        expect(await notificationCount(parent.user.id)).toBe(1);
        expect(await notificationCount(child.user.id)).toBe(1);
        const outbox = await outboxRows();
        expect(outbox.every((r) => r.status === 'sent' && r.notification_id !== null)).toBe(true);
        const notifIds = (await query(
            "SELECT id FROM notifications WHERE type = 'budget_reminder'"
        )).rows.map((r) => r.id as string);
        expect(outbox.map((r) => r.notification_id).sort()).toEqual([...notifIds].sort());

        // After commit, retries never duplicate.
        await checkBudgetReminders(DUE_NOW);
        await deliverBudgetReminderOutbox(DUE_NOW);
        expect(await notificationCount(parent.user.id)).toBe(1);
        expect(await notificationCount(child.user.id)).toBe(1);
        expect(await claimRows()).toHaveLength(1);
    });
});

describe('push tracked per push_subscriptions.id', () => {
    it('a failing endpoint is retried alone; the successful endpoint is sent exactly once', async () => {
        const series = await setupSeries();
        const subOk = await addSub(parent.user.id, 'ok');
        const subKo = await addSub(parent.user.id, 'ko');

        const calls: string[] = [];
        const payloads: PushPayload[] = [];
        let koFails = true;
        setPushSenderForTests(async (sub: PushSubscriptionTarget, payload: PushPayload): Promise<PushSendOutcome> => {
            calls.push(sub.id);
            payloads.push(payload);
            if (sub.id === subKo && koFails) {
                return { ok: false, kind: 'error', error: 'injected push failure' };
            }
            return { ok: true };
        });

        // Pass 1: in-app delivered, push attempted on both endpoints.
        await checkBudgetReminders(DUE_NOW);
        expect(await notificationCount(parent.user.id)).toBe(1);
        expect([...calls].sort()).toEqual([subOk, subKo].sort());
        // Deterministic per-occurrence tag: a duplicate push collapses on clients.
        expect(payloads[0].tag).toBe(`budget-reminder-${series.id}-2026-06-12-2`);
        expect(payloads[0].url).toBe('/budget');

        const rows = await pushRows();
        expect(rows).toHaveLength(2);
        const okRow = rows.find((r) => r.subscription_id === subOk)!;
        const koRow = rows.find((r) => r.subscription_id === subKo)!;
        expect(okRow.status).toBe('sent');
        expect(okRow.attempts).toBe(1);
        expect(koRow.status).toBe('failed');
        expect(koRow.attempts).toBe(1);
        expect(koRow.last_error).toBe('injected push failure');
        expect(koRow.lease_expires_at).toBeNull();
        // Deterministic backoff: the exact next_attempt_at is predictable.
        const expectedNext = DUE_NOW.getTime() + pushBackoffDelayMs(1, koRow.id);
        expect(koRow.next_attempt_at!.getTime()).toBe(expectedNext);

        // Pass 2, before the backoff elapses: nothing is re-sent.
        calls.length = 0;
        await checkBudgetReminders(new Date(DUE_NOW.getTime() + 1_000));
        expect(calls).toEqual([]);
        expect((await pushRows()).find((r) => r.id === koRow.id)!.status).toBe('failed');

        // Pass 3, after the backoff: ONLY the failed endpoint is retried, and succeeds.
        koFails = false;
        calls.length = 0;
        await checkBudgetReminders(new Date(expectedNext + 1_000));
        expect(calls).toEqual([subKo]);
        const after = await pushRows();
        const okAfter = after.find((r) => r.subscription_id === subOk)!;
        expect(okAfter.status).toBe('sent');
        expect(okAfter.attempts).toBe(1); // never re-sent
        const koAfter = after.find((r) => r.subscription_id === subKo)!;
        expect(koAfter.status).toBe('sent');
        expect(koAfter.attempts).toBe(2);
        // The in-app notification is still exactly one.
        expect(await notificationCount(parent.user.id)).toBe(1);
    });

    it('a gone subscription (410/404) is removed and never retried', async () => {
        await setupSeries();
        const subGone = await addSub(parent.user.id, 'gone');
        const subOk = await addSub(parent.user.id, 'ok2');
        setPushSenderForTests(async (sub: PushSubscriptionTarget): Promise<PushSendOutcome> =>
            sub.id === subGone
                ? { ok: false, kind: 'gone', statusCode: 410, error: 'gone' }
                : { ok: true }
        );

        await checkBudgetReminders(DUE_NOW);
        // The dead subscription is deleted; its tracked row cascaded away.
        const subs = await query('SELECT id FROM push_subscriptions WHERE user_id = $1', [parent.user.id]);
        expect(subs.rows.map((r) => r.id)).toEqual([subOk]);
        const rows = await pushRows();
        expect(rows).toHaveLength(1);
        expect(rows[0].subscription_id).toBe(subOk);
        expect(rows[0].status).toBe('sent');

        // A later pass neither resurrects nor retries anything.
        await checkBudgetReminders(new Date(DUE_NOW.getTime() + 3_600_000));
        expect(await pushRows()).toHaveLength(1);
        expect(await notificationCount(parent.user.id)).toBe(1);
    });

    it('an unconfigured push releases the row without counting an attempt', async () => {
        await setupSeries();
        await addSub(parent.user.id, 'unconfigured');
        // The real sender returns 'unconfigured' when no VAPID keys are set (same
        // early return as sendPushToUser); the seam makes the test independent
        // of the environment.
        setPushSenderForTests(async (): Promise<PushSendOutcome> => ({
            ok: false, kind: 'unconfigured', error: 'push_not_configured',
        }));

        await checkBudgetReminders(DUE_NOW);
        expect(await notificationCount(parent.user.id)).toBe(1);
        let rows = await pushRows();
        expect(rows).toHaveLength(1);
        expect(rows[0].status).toBe('pending');
        expect(rows[0].attempts).toBe(0);
        expect(rows[0].last_error).toBeNull();
        expect(rows[0].lease_expires_at).toBeNull();

        // A later pass with a working sender delivers it.
        setPushSenderForTests(async (): Promise<PushSendOutcome> => ({ ok: true }));
        await checkBudgetReminders(new Date(DUE_NOW.getTime() + 60_000));
        rows = await pushRows();
        expect(rows[0].status).toBe('sent');
        expect(rows[0].attempts).toBe(1);
    });

    it('a delivery that keeps failing stops after PUSH_MAX_ATTEMPTS', async () => {
        await setupSeries();
        await addSub(parent.user.id, 'maxattempts');
        setPushSenderForTests(async (): Promise<PushSendOutcome> => ({
            ok: false, kind: 'error', error: 'always failing',
        }));

        let now = DUE_NOW.getTime();
        await checkBudgetReminders(new Date(now));
        for (let i = 0; i < PUSH_MAX_ATTEMPTS + 2; i++) {
            const row = (await pushRows())[0];
            if (row.attempts >= PUSH_MAX_ATTEMPTS) break;
            now = row.next_attempt_at!.getTime() + 1_000;
            await checkBudgetReminders(new Date(now));
        }
        const row = (await pushRows())[0];
        expect(row.status).toBe('failed');
        expect(row.attempts).toBe(PUSH_MAX_ATTEMPTS);

        // Even long after, the row is never attempted again.
        await checkBudgetReminders(new Date(now + 7 * 86_400_000));
        expect((await pushRows())[0].attempts).toBe(PUSH_MAX_ATTEMPTS);
        expect(await notificationCount(parent.user.id)).toBe(1);
    });
});

describe('recipients: the whole family, each in their own language', () => {
    it('delivers one notification per account, localized per account, and tracks push per account', async () => {
        const child = await makeChild('es');
        await setupSeries();
        const parentSub = await addSub(parent.user.id, 'parent');
        const childSub = await addSub(child.user.id, 'child');
        const sent: Array<{ sub: string; title: string; userId?: string; familyOwnerId?: string }> = [];
        setPushSenderForTests(async (sub: PushSubscriptionTarget, payload: PushPayload): Promise<PushSendOutcome> => {
            sent.push({
                sub: sub.id,
                title: payload.title,
                userId: payload.userId,
                familyOwnerId: payload.familyOwnerId,
            });
            return { ok: true };
        });

        await checkBudgetReminders(DUE_NOW);

        // One in-app notification per account, each in its own language.
        const parentNotif = await query(
            "SELECT title, message FROM notifications WHERE type = 'budget_reminder' AND user_id = $1",
            [parent.user.id]
        );
        const childNotif = await query(
            "SELECT title, message FROM notifications WHERE type = 'budget_reminder' AND user_id = $1",
            [child.user.id]
        );
        expect(parentNotif.rows).toHaveLength(1);
        expect(childNotif.rows).toHaveLength(1);
        expect(parentNotif.rows[0].title).toBe('⏰ Rappel budget : Loyer');
        expect(childNotif.rows[0].title).toBe('⏰ Recordatorio de presupuesto: Loyer');
        expect(parentNotif.rows[0].message).toContain('800');

        // One outbox row per account, both sent with their notification id.
        const outbox = await outboxRows();
        expect(outbox).toHaveLength(2);
        expect(outbox.every((r) => r.status === 'sent' && r.notification_id !== null)).toBe(true);

        // One tracked push per subscription, each on its own account.
        const rows = await pushRows();
        expect(rows).toHaveLength(2);
        expect(rows.map((r) => r.subscription_id).sort()).toEqual([parentSub, childSub].sort());
        expect(rows.every((r) => r.status === 'sent')).toBe(true);
        const titleBySub = Object.fromEntries(sent.map((s) => [s.sub, s.title]));
        expect(titleBySub[parentSub]).toBe('⏰ Rappel budget : Loyer');
        expect(titleBySub[childSub]).toBe('⏰ Recordatorio de presupuesto: Loyer');
        // The worker can therefore refuse a push delivered to the wrong account
        // or to a different family after a switch on a shared device.
        expect(sent).toEqual(expect.arrayContaining([
            expect.objectContaining({
                sub: parentSub,
                userId: parent.user.id,
                familyOwnerId: parent.user.id,
            }),
            expect.objectContaining({
                sub: childSub,
                userId: child.user.id,
                familyOwnerId: parent.user.id,
            }),
        ]));
    });
});

describe('idempotence across passes', () => {
    it('repeated passes and boots never duplicate claim, notification or push', async () => {
        const child = await makeChild();
        await setupSeries();
        await addSub(parent.user.id, 'idem');
        let pushCalls = 0;
        setPushSenderForTests(async (): Promise<PushSendOutcome> => {
            pushCalls++;
            return { ok: true };
        });

        for (const now of [
            DUE_NOW,
            DUE_NOW,
            new Date(DUE_NOW.getTime() + 3_600_000),
            new Date(DUE_NOW.getTime() + 86_400_000), // next day, occurrence still ahead
        ]) {
            await checkBudgetReminders(now);
        }
        expect(await claimRows()).toHaveLength(1);
        expect(await outboxRows()).toHaveLength(2);
        expect(await notificationCount(parent.user.id)).toBe(1);
        expect(await notificationCount(child.user.id)).toBe(1);
        expect(pushCalls).toBe(1);
        expect((await pushRows())[0].status).toBe('sent');
    });
});

describe('purge by occurrence (unchanged) takes the outbox rows with it', () => {
    it('future occurrences survive, past occurrences are purged with their outbox and push rows', async () => {
        // Real-now-relative dates: the occurrence must be ahead of the DB's
        // CURRENT_DATE whatever the day the suite runs.
        const zone = 'Europe/Paris';
        const now0 = new Date();
        const j = dayInZone(now0, zone);
        const occ = addDays(j, 10);
        const series = (await addRecurring({
            label: 'Cotisation', amount: 90, category: 'Assurance',
            start_date: occ, recurrence_frequency: 'yearly',
        })).body.data;
        await put(`/api/budget/recurring/${series.id}/reminder`, { reminder_days: 365 });
        const sub = await addSub(parent.user.id, 'purge');
        setPushSenderForTests(async (): Promise<PushSendOutcome> => ({ ok: true }));

        // The reminder day (occ - 365) is long past → due at now0; the occurrence
        // itself (j + 10) is still ahead → claimed, delivered, tracked.
        await checkBudgetReminders(now0);
        expect(await claimRows()).toEqual([
            { recurring_expense_id: series.id, occurrence_date: occ, reminder_days: 365 },
        ]);
        expect(await outboxRows()).toHaveLength(1);
        expect(await pushRows()).toHaveLength(1);

        // A past occurrence, with its claim + outbox + push rows.
        await query(
            `INSERT INTO annual_reminder_log (recurring_expense_id, occurrence_date, reminder_days)
             VALUES ($1, CURRENT_DATE - interval '3 days', 365)`,
            [series.id]
        );
        await query(
            `INSERT INTO annual_reminder_outbox (recurring_expense_id, occurrence_date, reminder_days, user_id)
             VALUES ($1, CURRENT_DATE - interval '3 days', 365, $2)`,
            [series.id, parent.user.id]
        );
        const pastOutbox = await query(
            `SELECT id FROM annual_reminder_outbox WHERE occurrence_date = CURRENT_DATE - interval '3 days'`
        );
        await query(
            'INSERT INTO annual_reminder_push_outbox (outbox_id, subscription_id) VALUES ($1, $2)',
            [pastOutbox.rows[0].id, sub]
        );
        expect(await pushRows()).toHaveLength(2);

        await pruneBudgetReminderLog();

        // The future occurrence is untouched...
        expect(await claimRows()).toEqual([
            { recurring_expense_id: series.id, occurrence_date: occ, reminder_days: 365 },
        ]);
        const outbox = await outboxRows();
        expect(outbox).toHaveLength(1);
        expect(outbox[0].status).toBe('sent');
        // ...and the past occurrence took its outbox and push rows with it (cascade).
        expect(await pushRows()).toHaveLength(1);
        expect(await notificationCount(parent.user.id)).toBe(1);
    });

    it('keeps the two-day extreme-zone safety boundary and prunes only older rows', async () => {
        const series = await setupSeries('Zone margin');
        await query(
            `INSERT INTO annual_reminder_log (recurring_expense_id, occurrence_date, reminder_days)
             VALUES
                ($1, CURRENT_DATE - interval '2 days', 2),
                ($1, CURRENT_DATE - interval '3 days', 2)`,
            [series.id]
        );

        await pruneBudgetReminderLog();

        const remaining = await query(
            `SELECT (occurrence_date = CURRENT_DATE - interval '2 days') AS boundary
             FROM annual_reminder_log`
        );
        expect(remaining.rows).toEqual([{ boundary: true }]);
    });
});

describe('boot reconciliation of expired leases', () => {
    it('an abandoned sending lease goes back to pending and is retried; a live lease is left alone', async () => {
        await setupSeries();
        const subA = await addSub(parent.user.id, 'leaseA');
        const subB = await addSub(parent.user.id, 'leaseB');
        setPushSenderForTests(async (): Promise<PushSendOutcome> => ({ ok: true }));

        await checkBudgetReminders(DUE_NOW);
        const rows = await pushRows();
        expect(rows).toHaveLength(2);
        const rowA = rows.find((r) => r.subscription_id === subA)!;
        const rowB = rows.find((r) => r.subscription_id === subB)!;

        // Simulate a crash mid-send on A (lease expired) and a live worker on B.
        await query(
            `UPDATE annual_reminder_push_outbox SET status = 'sending', lease_expires_at = $2 WHERE id = $1`,
            [rowA.id, new Date(DUE_NOW.getTime() - 1_000)]
        );
        await query(
            `UPDATE annual_reminder_push_outbox SET status = 'sending', lease_expires_at = $2 WHERE id = $1`,
            [rowB.id, new Date(DUE_NOW.getTime() + PUSH_LEASE_MS)]
        );

        const calls: string[] = [];
        setPushSenderForTests(async (sub: PushSubscriptionTarget): Promise<PushSendOutcome> => {
            calls.push(sub.id);
            return { ok: true };
        });

        const bootNow = new Date(DUE_NOW.getTime() + 60_000);
        await reconcileExpiredPushLeases(bootNow);
        let after = await pushRows();
        expect(after.find((r) => r.id === rowA.id)!.status).toBe('pending');
        expect(after.find((r) => r.id === rowB.id)!.status).toBe('sending');

        await deliverBudgetReminderOutbox(bootNow);
        // Only A is re-sent; B's live lease is not stolen.
        expect(calls).toEqual([subA]);
        after = await pushRows();
        expect(after.find((r) => r.id === rowA.id)!.status).toBe('sent');
        expect(after.find((r) => r.id === rowB.id)!.status).toBe('sending');
        expect(await notificationCount(parent.user.id)).toBe(1);
    });
});

describe('legacy claims (pre-outbox) are not replayed blindly', () => {
    it('a claim row without outbox intent skips the occurrence — no duplicate risk', async () => {
        const series = await setupSeries();
        // Simulate a claim written by the old code (before annual/0012): no outbox row.
        await query(
            `INSERT INTO annual_reminder_log (recurring_expense_id, occurrence_date, reminder_days)
             VALUES ($1, '2026-06-12', 2)`,
            [series.id]
        );

        await checkBudgetReminders(DUE_NOW);
        // The conflicting claim skips the occurrence: no intent, no notification.
        expect(await outboxRows()).toEqual([]);
        expect(await notificationCount(parent.user.id)).toBe(0);
        expect(await claimRows()).toHaveLength(1);
    });
});

describe('pushBackoffDelayMs', () => {
    it('is deterministic, bounded, exponential and capped', () => {
        // Deterministic: same inputs → same delay.
        expect(pushBackoffDelayMs(1, 'row-1')).toBe(pushBackoffDelayMs(1, 'row-1'));
        expect(pushBackoffDelayMs(4, 'row-1')).toBe(pushBackoffDelayMs(4, 'row-1'));
        // Seeds decorrelate rows (all six colliding is vanishingly unlikely).
        const delays = new Set(['a', 'b', 'c', 'd', 'e', 'f'].map((s) => pushBackoffDelayMs(1, s)));
        expect(delays.size).toBeGreaterThan(1);
        // Bounds: [cap/2, cap) per attempt, never above the maximum.
        for (let attempt = 1; attempt <= PUSH_MAX_ATTEMPTS + 5; attempt++) {
            const capped = Math.min(PUSH_BACKOFF_MAX_MS, PUSH_BACKOFF_BASE_MS * 2 ** (attempt - 1));
            const delay = pushBackoffDelayMs(attempt, 'row-x');
            expect(delay).toBeGreaterThanOrEqual(Math.floor(capped / 2));
            expect(delay).toBeLessThan(capped);
            expect(delay).toBeLessThanOrEqual(PUSH_BACKOFF_MAX_MS);
        }
        // Exponential growth: attempt 3's floor reaches attempt 1's cap × 2.
        expect(pushBackoffDelayMs(3, 'row-x')).toBeGreaterThanOrEqual(PUSH_BACKOFF_BASE_MS * 2);
        // The cap holds far beyond the maximum attempt count.
        expect(pushBackoffDelayMs(100, 'row-x')).toBeLessThanOrEqual(PUSH_BACKOFF_MAX_MS);
        expect(pushBackoffDelayMs(100, 'row-x')).toBeGreaterThanOrEqual(PUSH_BACKOFF_MAX_MS / 2);
    });
});

describe('sendPushToUser compatibility', () => {
    it('keeps its never-throw best-effort contract for existing callers', async () => {
        // No subscription for this account: returns early, whatever the VAPID config.
        await expect(
            sendPushToUser(parent.user.id, { title: 't', body: 'b' })
        ).resolves.toBeUndefined();
    });

    it('stamps the subscription account and current family on legacy sends', async () => {
        const child = await makeChild();
        const subscriptionId = await addSub(child.user.id, 'legacy-identity');
        const sent: Array<{ target: PushSubscriptionTarget; payload: PushPayload }> = [];
        setPushSenderForTests(async (target, payload) => {
            sent.push({ target, payload });
            return { ok: true };
        });

        await sendPushToUser(child.user.id, {
            title: 't',
            body: 'b',
            // A caller cannot spoof another account: the subscription identity wins.
            userId: parent.user.id,
            familyOwnerId: 'spoofed-family',
        });

        expect(sent).toHaveLength(1);
        expect(sent[0].target).toMatchObject({
            id: subscriptionId,
            userId: child.user.id,
            familyOwnerId: parent.user.id,
        });
        expect(sent[0].payload).toMatchObject({
            title: 't',
            body: 'b',
            userId: child.user.id,
            familyOwnerId: parent.user.id,
        });
    });
});
