import cron from 'node-cron';
import { query, withTransaction } from '../db';
import { broadcast } from './broadcaster';
import type { LocalizedTexts } from './notifications';
import { sendPushToSubscription, pushBackoffDelayMs, PUSH_LEASE_MS, PUSH_MAX_ATTEMPTS, type PushPayload } from './pushService';
import { Language, LANGUAGES, writingLanguage } from './languages';
import logger from './logger';
import { describeLeadTime } from './reminderScheduler';
import { addDays, dayInZone, familyTimeZone, instantInZone, serverTimeZone } from './timeZone';
import { expandRecurringTransactions } from './budgetRecurrence';

// Budget reminders (fonctionnalité 3, mécanisme B): a recurring series with
// reminder_days = X is notified X days before each occurrence, at
// BUDGET_REMINDER_HOUR on the family's own clocks (the same convention as
// all-day appointment reminders). The other mechanism — the linked all-day
// calendar event and its reminders — is untouched.
//
// Delivery follows the appointment_reminder_log / birthday_notice_log pattern,
// hardened with a transactional OUTBOX (annual/0012) so a failure after the
// claim is retried instead of lost in a warn:
//
// 1. CLAIM — the annual_reminder_log row and the delivery intent (one
//    annual_reminder_outbox row per family account) are written in a SINGLE
//    transaction. A crash before COMMIT leaves neither claim nor intent, and
//    the next pass reclaims the occurrence.
// 2. IN-APP — the notification INSERT and the outbox marking (status 'sent' +
//    notification_id) commit in one transaction: crash before commit => the
//    row stays 'pending' and the retry inserts it; after commit => retries
//    skip it. Exactly one notification per account, ever.
// 3. PUSH — tracked PER push_subscriptions.id (annual_reminder_push_outbox):
//    an endpoint that succeeded is never re-sent when another endpoint is
//    retried. States pending / sending (lease) / sent / failed, with attempts,
//    next_attempt_at (exponential backoff, deterministic jitter, capped),
//    last_error, and boot reconciliation of expired leases.
//
// The boot pass is the catch-up after a reboot (a reminder whose day arrived
// while the server was down is sent as long as the occurrence itself has not
// passed). Recipients stay the WHOLE family, in each account's own language.
//
// Documented limits:
// - Claims written before annual/0012 have no outbox row; they are NOT
//   replayed blindly (the old code may already have notified) — the
//   conflicting claim skips the occurrence, as before.
// - web-push has no idempotency key: a crash after the provider accepted a
//   push but before the local 'sent' commit makes the retry send a second
//   push. The payload tag is deterministic per occurrence, so clients that
//   honor tags collapse the duplicate; the in-app notification is
//   exactly-once. This uncertain network window is inherent to web push.

/** The hour of the day, on the family's clocks, at which budget reminders go out. */
export const BUDGET_REMINDER_HOUR = 9;

const TITLE: Record<Language, (label: string) => string> = {
    fr: (label) => `⏰ Rappel budget : ${label}`,
    en: (label) => `⏰ Budget reminder: ${label}`,
    pt: (label) => `⏰ Lembrete de orçamento: ${label}`,
    ru: (label) => `⏰ Напоминание о бюджете: ${label}`,
    es: (label) => `⏰ Recordatorio de presupuesto: ${label}`,
    ca: (label) => `⏰ Recordatori de pressupost: ${label}`,
    zh: (label) => `⏰ 预算提醒：${label}`,
    de: (label) => `⏰ Budget-Erinnerung: ${label}`,
};

const TODAY: Record<Language, string> = {
    fr: "aujourd'hui",
    en: 'today',
    pt: 'hoje',
    ru: 'сегодня',
    es: 'hoy',
    ca: 'avui',
    zh: '今天',
    de: 'heute',
};

const BODY: Record<Language, (label: string, amount: string, when: string) => string> = {
    fr: (label, amount, when) => `${label} : ${amount} prévu ${when}`,
    en: (label, amount, when) => `${label}: ${amount} due ${when}`,
    pt: (label, amount, when) => `${label}: ${amount} previsto para ${when}`,
    ru: (label, amount, when) => `${label}: ${amount} — ${when}`,
    es: (label, amount, when) => `${label}: ${amount} — ${when}`,
    ca: (label, amount, when) => `${label}: ${amount} — ${when}`,
    zh: (label, amount, when) => `${label}：${amount}（${when}）`,
    de: (label, amount, when) => `${label}: ${amount} — ${when}`,
};

/** "dans 3 jours" / "in 3 days", lower-cased to sit inside the sentence. */
const whenText = (days: number, lang: Language): string => {
    if (days === 0) return TODAY[lang];
    const text = describeLeadTime(days * 24 * 60, lang);
    return text.charAt(0).toLowerCase() + text.slice(1);
};

const textsFor = (label: string, amount: string, days: number): LocalizedTexts =>
    Object.fromEntries(
        LANGUAGES.map((language) => [
            language,
            {
                title: TITLE[language](label).slice(0, 255),
                message: BODY[language](label, amount, whenText(days, language)),
            },
        ]),
    ) as LocalizedTexts;

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * Claims one due occurrence: the annual_reminder_log row AND the delivery
 * intent (one annual_reminder_outbox row per family account) in a SINGLE
 * transaction. A crash before COMMIT leaves neither claim nor intent, so the
 * next pass reclaims and delivers; an already-existing claim (previous pass,
 * or a legacy pre-outbox row) makes the whole transaction a no-op — legacy
 * claims are never replayed blindly, see the header comment.
 */
const claimOccurrence = async (
    seriesId: string,
    occurrenceDate: string,
    days: number,
    familyOwnerId: string
): Promise<boolean> =>
    withTransaction(async (tx) => {
        const claimed = await tx.query(
            `INSERT INTO annual_reminder_log (recurring_expense_id, occurrence_date, reminder_days)
             VALUES ($1, $2::date, $3)
             ON CONFLICT DO NOTHING
             RETURNING 1`,
            [seriesId, occurrenceDate, days]
        );
        if (claimed.rows.length === 0) return false;
        // The intent: one outbox row per account of the family (owner + children).
        await tx.query(
            `INSERT INTO annual_reminder_outbox (recurring_expense_id, occurrence_date, reminder_days, user_id)
             SELECT $1, $2::date, $3, u.id
             FROM users u
             WHERE u.id = $4 OR u.family_owner_id = $4
             ON CONFLICT DO NOTHING`,
            [seriesId, occurrenceDate, days, familyOwnerId]
        );
        return true;
    });

/**
 * The claim pass: every reminder due at `now`, in every family's own zone.
 * One family in error (unreadable zone, failed claim…) must not block the
 * others: each family is processed in its own try/catch.
 */
const claimDueReminders = async (now: Date): Promise<void> => {
    const { rows: series } = await query(
        `SELECT re.id, re.user_id, re.label, re.amount, re.reminder_days,
                re.start_date, re.debit_day, re.recurrence_frequency,
                re.recurrence_interval, re.recurrence_until, re.is_active
         FROM recurring_expenses re
         WHERE re.reminder_days IS NOT NULL
           AND re.is_active = true`
    );
    if (series.length === 0) return;

    const byFamily = new Map<string, any[]>();
    for (const row of series) {
        const list = byFamily.get(row.user_id) ?? [];
        list.push(row);
        byFamily.set(row.user_id, list);
    }

    for (const [userId, familySeries] of byFamily) {
        try {
            const zone = await familyTimeZone(userId);
            const today = dayInZone(now, zone);

            for (const item of familySeries) {
                const days = Number(item.reminder_days);
                // Only occurrences from today up to today+days can have their
                // reminder day reached while the occurrence is still ahead.
                const occurrences = expandRecurringTransactions(
                    [item],
                    today,
                    addDays(today, days)
                );

                for (const occurrence of occurrences) {
                    const occurrenceDate: string = occurrence.occurrence_date;
                    const reminderDay = addDays(occurrenceDate, -days);
                    const due = instantInZone(
                        `${reminderDay}T${pad(BUDGET_REMINDER_HOUR)}:00:00`,
                        zone
                    );
                    // Not yet 09:00 on the reminder day — the next pass will take it.
                    if (now.getTime() < due.getTime()) continue;

                    if (await claimOccurrence(String(item.id), occurrenceDate, days, userId)) {
                        logger.info('budget.reminder_claimed', {
                            recurringExpenseId: item.id,
                            occurrenceDate,
                            reminderDays: days,
                        });
                    }
                }
            }
        } catch (err) {
            logger.error('budget.reminder_family_error', {
                userId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
};

interface InAppRow {
    id: string;
    user_id: string;
    recurring_expense_id: string;
    reminder_days: number;
    label: string;
    amount: string;
    language: string | null;
}

/**
 * Delivers the in-app notification of one outbox row: the INSERT into
 * notifications and the marking of the row (status 'sent' + notification_id)
 * commit in ONE transaction. Crash before COMMIT => no notification row and
 * the outbox row stays 'pending', so the retry inserts it; after COMMIT =>
 * the row is 'sent' and every retry skips it. Returns true when delivered.
 */
const deliverInAppRow = async (row: InAppRow): Promise<boolean> =>
    withTransaction(async (tx) => {
        // Re-check under the row lock: another pass may have delivered the row
        // since the queue was read.
        const current = await tx.query(
            'SELECT status FROM annual_reminder_outbox WHERE id = $1 FOR UPDATE',
            [row.id]
        );
        if (current.rows[0]?.status !== 'pending') return false;

        const days = Number(row.reminder_days);
        const lang = writingLanguage(row.language);
        const text = textsFor(String(row.label), String(Number(row.amount)), days)[lang];
        const inserted = await tx.query(
            `INSERT INTO notifications (user_id, title, message, type, related_id, url)
             VALUES ($1, $2, $3, 'budget_reminder', $4, '/budget')
             RETURNING id`,
            [row.user_id, text.title, text.message, row.recurring_expense_id]
        );
        await tx.query(
            `UPDATE annual_reminder_outbox
             SET status = 'sent', notification_id = $2, sent_at = now()
             WHERE id = $1`,
            [row.id, inserted.rows[0].id]
        );
        // The WebSocket refresh only fires once the transaction has committed.
        tx.afterCommit(() =>
            broadcast(row.user_id, { type: 'update', entity: 'notifications', action: 'created' })
        );
        return true;
    });

const deliverInAppNotifications = async (): Promise<void> => {
    const { rows } = await query(
        `SELECT o.id, o.user_id, o.recurring_expense_id, o.reminder_days,
                re.label, re.amount, u.language
         FROM annual_reminder_outbox o
         JOIN recurring_expenses re ON re.id = o.recurring_expense_id
         JOIN users u ON u.id = o.user_id
         WHERE o.status = 'pending'
         ORDER BY o.created_at
         LIMIT 200`
    );
    for (const row of rows as InAppRow[]) {
        try {
            if (await deliverInAppRow(row)) {
                logger.info('budget.reminder_sent', {
                    outboxId: row.id,
                    userId: row.user_id,
                    recurringExpenseId: row.recurring_expense_id,
                });
            }
        } catch (err) {
            // The row stays 'pending': retried on the next pass.
            logger.warn('budget.reminder_inapp_failed', {
                outboxId: row.id,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
};

/** Reconciles abandoned 'sending' claims: a worker that crashed mid-send left
 * its lease behind; once the lease has expired the row goes back to 'pending'
 * and is retried. Runs at boot and at the head of every delivery pass.
 * Never throws. */
export async function reconcileExpiredPushLeases(now: Date = new Date()): Promise<void> {
    try {
        const result = await query(
            `UPDATE annual_reminder_push_outbox
             SET status = 'pending', lease_expires_at = NULL
             WHERE status = 'sending' AND lease_expires_at <= $1`,
            [now]
        );
        if ((result.rowCount ?? 0) > 0) {
            logger.info('budget.reminder_push_leases_reconciled', { count: result.rowCount });
        }
    } catch (err) {
        logger.error('budget.reminder_push_reconcile_error', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

interface PushRow {
    id: string;
    attempts: number;
    subscription_id: string;
    endpoint: string;
    keys: { auth: string; p256dh: string };
    user_id: string;
    family_owner_id: string;
    recurring_expense_id: string;
    occurrence_date: string;
    reminder_days: number;
    label: string;
    amount: string;
    language: string | null;
}

/**
 * Sends one tracked push row and records the outcome. The row is first claimed
 * with a lease, so exactly one worker sends it; the send itself happens between
 * the claim and the outcome write — the uncertain network window documented in
 * the header comment (mitigated by the deterministic per-occurrence tag).
 */
const deliverPushRow = async (row: PushRow, now: Date): Promise<void> => {
    const claimed = await query(
        `UPDATE annual_reminder_push_outbox
         SET status = 'sending', lease_expires_at = $2
         WHERE id = $1
           AND (
               status = 'pending'
               OR (status = 'failed' AND next_attempt_at <= $3 AND attempts < $4)
               OR (status = 'sending' AND lease_expires_at <= $3)
           )
         RETURNING id`,
        [row.id, new Date(now.getTime() + PUSH_LEASE_MS), now, PUSH_MAX_ATTEMPTS]
    );
    if (claimed.rows.length === 0) return; // not due yet, or another worker holds the lease

    const days = Number(row.reminder_days);
    const lang = writingLanguage(row.language);
    const text = textsFor(String(row.label), String(Number(row.amount)), days)[lang];
    const payload: PushPayload = {
        title: text.title,
        body: text.message,
        url: '/budget',
        // Deterministic per occurrence: a duplicate push (crash between the
        // provider's accept and the local commit) carries the same tag and
        // collapses on clients that honor tags, instead of stacking.
        tag: `budget-reminder-${row.recurring_expense_id}-${String(row.occurrence_date).slice(0, 10)}-${days}`,
    };

    const outcome = await sendPushToSubscription(
        {
            id: row.subscription_id,
            endpoint: row.endpoint,
            keys: row.keys,
            userId: row.user_id,
            familyOwnerId: row.family_owner_id,
        },
        payload
    );

    if (outcome.ok) {
        await query(
            `UPDATE annual_reminder_push_outbox
             SET status = 'sent', sent_at = now(), attempts = attempts + 1,
                 last_error = NULL, next_attempt_at = NULL, lease_expires_at = NULL
             WHERE id = $1`,
            [row.id]
        );
        return;
    }
    if (outcome.kind === 'gone') {
        // 410/404: the subscription is dead — same removal as sendPushToUser;
        // the tracked row disappears with it (ON DELETE CASCADE).
        await query('DELETE FROM push_subscriptions WHERE id = $1 AND user_id = $2', [row.subscription_id, row.user_id]);
        logger.info('push.subscription_removed', { endpoint: row.endpoint.slice(0, 40) });
        return;
    }
    if (outcome.kind === 'unconfigured') {
        // No VAPID keys: nothing was attempted. Release the row untouched (no
        // attempt counted, no backoff) so it can go out once push is configured.
        await query(
            `UPDATE annual_reminder_push_outbox
             SET status = 'pending', lease_expires_at = NULL
             WHERE id = $1`,
            [row.id]
        );
        return;
    }
    // Retryable failure: exponential backoff with deterministic jitter, capped,
    // and a maximum attempt count after which the row stays 'failed'.
    const attempt = Number(row.attempts) + 1;
    const nextAttemptAt = new Date(now.getTime() + pushBackoffDelayMs(attempt, row.id));
    await query(
        `UPDATE annual_reminder_push_outbox
         SET status = 'failed', attempts = attempts + 1, last_error = $2,
             next_attempt_at = $3, lease_expires_at = NULL
         WHERE id = $1`,
        [row.id, outcome.error.slice(0, 500), nextAttemptAt]
    );
    logger.warn('budget.reminder_push_retry_scheduled', {
        pushOutboxId: row.id,
        attempt,
        nextAttemptAt: nextAttemptAt.toISOString(),
        error: outcome.error,
    });
};

const deliverPushNotifications = async (now: Date): Promise<void> => {
    // Track the CURRENT subscriptions of every delivered account: a subscription
    // added after the claim still receives the push while its outbox row lives
    // (the old code only saw the subscriptions present at send time). Push follows
    // the in-app delivery, like createNotification always did (insert, then push).
    await query(
        `INSERT INTO annual_reminder_push_outbox (outbox_id, subscription_id)
         SELECT o.id, ps.id
         FROM annual_reminder_outbox o
         JOIN push_subscriptions ps ON ps.user_id = o.user_id
         WHERE o.status = 'sent'
           AND NOT EXISTS (
               SELECT 1 FROM annual_reminder_push_outbox p
               WHERE p.outbox_id = o.id AND p.subscription_id = ps.id
           )
         ON CONFLICT DO NOTHING`
    );

    const { rows } = await query(
        `SELECT p.id, p.attempts, ps.id AS subscription_id, ps.endpoint, ps.keys,
                ps.user_id, COALESCE(subscriber.family_owner_id, subscriber.id) AS family_owner_id,
                o.recurring_expense_id, o.occurrence_date, o.reminder_days,
                re.label, re.amount, u.language
         FROM annual_reminder_push_outbox p
         JOIN push_subscriptions ps ON ps.id = p.subscription_id
         JOIN annual_reminder_outbox o ON o.id = p.outbox_id
         JOIN recurring_expenses re ON re.id = o.recurring_expense_id
         JOIN users u ON u.id = o.user_id
         JOIN users subscriber ON subscriber.id = ps.user_id
         WHERE o.status = 'sent'
           AND (
               p.status = 'pending'
               OR (p.status = 'failed' AND p.next_attempt_at <= $1 AND p.attempts < $2)
           )
         ORDER BY p.created_at
         LIMIT 200`,
        [now, PUSH_MAX_ATTEMPTS]
    );

    for (const row of rows as PushRow[]) {
        try {
            await deliverPushRow(row, now);
        } catch (err) {
            logger.warn('budget.reminder_push_failed', {
                pushOutboxId: row.id,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
};

/**
 * The delivery pass: everything claimed but not yet delivered, in every family —
 * first deliveries and retries of previous failures alike. Each phase is
 * isolated so one failure does not block the others. Exported for the tests;
 * never throws.
 */
export async function deliverBudgetReminderOutbox(now: Date = new Date()): Promise<void> {
    await reconcileExpiredPushLeases(now);
    try {
        await deliverInAppNotifications();
    } catch (err) {
        logger.error('budget.reminder_inapp_error', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
    try {
        await deliverPushNotifications(now);
    } catch (err) {
        logger.error('budget.reminder_push_error', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * One pass: claim every reminder due at `now` (claim + delivery intent in one
 * transaction per occurrence), then deliver everything still pending. Exported
 * for the tests; the scheduler calls it every 15 minutes and once at boot.
 * Never throws.
 */
export async function checkBudgetReminders(now: Date = new Date()): Promise<void> {
    try {
        await claimDueReminders(now);
    } catch (err) {
        logger.error('budget.reminder_error', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
    await deliverBudgetReminderOutbox(now);
}

export async function pruneBudgetReminderLog(): Promise<void> {
    try {
        // Prune by OCCURRENCE, never by row age (sent_at): the expansion window
        // starts at today, so an occurrence can only be re-requested while it is
        // still ahead. Purging on sent_at would delete the idempotence row of any
        // occurrence whose reminder_days > 60 while the occurrence is still in
        // the window → the reminder would be re-sent every 15 min until then.
        // The 2-day margin covers the maximum calendar-date spread between a
        // family zone and the server's CURRENT_DATE (extreme zones can be two
        // calendar days apart). An occurrence older than that can never enter
        // the claim window again, so its rows are pure history.
        // The outbox rows follow the claim through their composite FK (ON DELETE
        // CASCADE), and the push rows follow the outbox: the purge stays a single
        // statement, by occurrence, and takes the technical rows with it.
        await query("DELETE FROM annual_reminder_log WHERE occurrence_date < CURRENT_DATE - interval '2 days'");
    } catch (err) {
        logger.error('budget.reminder_prune_error', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

export function startBudgetReminderScheduler(): void {
    const tz = serverTimeZone();

    // Every 15 minutes: a reminder is due at 09:00 on each family's clocks,
    // whatever zone the server runs in. The same pass retries failed deliveries
    // whose backoff has elapsed (retry granularity = the pass interval).
    cron.schedule('*/15 * * * *', () => {
        void checkBudgetReminders();
    }, { timezone: tz });
    cron.schedule('18 3 * * *', () => {
        void pruneBudgetReminderLog();
    }, { timezone: tz });
    // Catch-up right after boot: reminders whose day arrived while the server
    // was down go out now, unless the occurrence has already passed. Deliveries
    // interrupted mid-send are reconciled first — expired leases go back to
    // 'pending' and are retried by the same pass.
    void reconcileExpiredPushLeases();
    void checkBudgetReminders();

    logger.info('budget_reminder.scheduler_started', { timezone: tz });
}
