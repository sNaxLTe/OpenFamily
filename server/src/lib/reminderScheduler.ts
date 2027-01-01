import cron from 'node-cron';
import { format } from 'date-fns';
import { query, withTransaction } from '../db';
import { sendPushToUser } from './pushService';
import logger from './logger';
import { expandRecurringAppointments } from './appointmentRecurrence';
import { ALL_DAY_REMINDER_HOUR, MAX_REMINDER_MINUTES, normalizeReminderMinutes } from './reminders';
import { Language, writingLanguage } from './languages';
import { checkBirthdays } from './birthdays';
import { dayInZone, instantInZone, isTimeZone, serverTimeZone } from './timeZone';

interface Occurrence {
    id: string;
    /** Stable family identity, including for legacy rows owned by a member account. */
    family_owner_id: string;
    title: string;
    /** Naive local timestamp string ('YYYY-MM-DDTHH:mm:ss') — see the pg type parser in db.ts */
    start_time: string;
    location?: string | null;
    is_all_day?: boolean;
    reminder_minutes?: unknown;
    /** family_members.id values; an empty/missing list means the whole family. */
    family_member_ids?: unknown;
    language: string;
    /** The family's zone, when it chose one (users.timezone of the owner). */
    timezone?: string | null;
    /** Present on expanded recurring occurrences ('<id>:<YYYY-MM-DD>'); absent on a master. */
    occurrence_id?: string;
}

interface FamilyAccount {
    id: string;
    language: string;
}

interface FamilyDirectory {
    accounts: FamilyAccount[];
    /** Account id -> the family member profiles linked to that account. */
    memberIdsByAccount: Map<string, Set<string>>;
}

/** Load each family's accounts and profile links once per scheduler pass. */
const loadFamilyDirectories = async (ownerIds: string[]): Promise<Map<string, FamilyDirectory>> => {
    const directories = new Map<string, FamilyDirectory>();
    const { rows: accounts } = await query(
        `SELECT u.id, COALESCE(u.family_owner_id, u.id) AS family_owner_id,
                COALESCE(u.language, 'fr') AS language
         FROM users u
         WHERE u.id = ANY($1::uuid[]) OR u.family_owner_id = ANY($1::uuid[])
         ORDER BY (u.family_owner_id IS NULL) DESC, u.created_at, u.id`,
        [ownerIds]
    );
    for (const row of accounts as Array<{ id: string; family_owner_id: string; language: string }>) {
        const ownerId = String(row.family_owner_id);
        let directory = directories.get(ownerId);
        if (!directory) {
            directory = { accounts: [], memberIdsByAccount: new Map() };
            directories.set(ownerId, directory);
        }
        directory.accounts.push({ id: String(row.id), language: String(row.language) });
    }

    const { rows: members } = await query(
        `SELECT user_id, id, linked_user_id
         FROM family_members
         WHERE user_id = ANY($1::uuid[]) AND linked_user_id IS NOT NULL`,
        [ownerIds]
    );
    for (const row of members as Array<{ user_id: string; id: string; linked_user_id: string }>) {
        const directory = directories.get(String(row.user_id));
        if (!directory) continue;
        const accountId = String(row.linked_user_id);
        const memberIds = directory.memberIdsByAccount.get(accountId) ?? new Set<string>();
        memberIds.add(String(row.id));
        directory.memberIdsByAccount.set(accountId, memberIds);
    }
    return directories;
};

/**
 * Selected profiles notify their linked accounts only. No selection means every
 * account in the family, whatever its role. A selected profile without a linked
 * account has no delivery target: it must never fall back to the whole family.
 */
const recipientsOf = (occurrence: Occurrence, directory: FamilyDirectory): FamilyAccount[] => {
    const rawMemberIds = occurrence.family_member_ids;
    // NULL/missing is the legacy "nobody selected" value. Any other malformed
    // value fails closed: a corrupt import must never become a family broadcast.
    if (rawMemberIds === null || rawMemberIds === undefined) return directory.accounts;
    if (!Array.isArray(rawMemberIds)) return [];

    const selected = new Set<string>(
        rawMemberIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    );
    if (selected.size === 0) return rawMemberIds.length === 0 ? directory.accounts : [];

    return directory.accounts.filter((account) => {
        const linkedMemberIds = directory.memberIdsByAccount.get(account.id);
        if (!linkedMemberIds) return false;
        for (const memberId of selected) {
            if (linkedMemberIds.has(memberId)) return true;
        }
        return false;
    });
};

// appointments.start_time is a naive TIMESTAMP holding the family's wall-clock
// time. The SQL window is formatted as naive server-local strings (never
// toISOString(), which is UTC) and made wide enough for a family living in any
// other zone; the moment a reminder is due is then worked out in the family's
// own zone.
const toLocalNaive = (d: Date): string => format(d, "yyyy-MM-dd'T'HH:mm:ss");
// More than the furthest two zones can be apart.
const ZONE_SPREAD_MS = 27 * 60 * 60 * 1000;

/** The zone an occurrence's times are read in: its family's, or the server's. */
const zoneOf = (occurrence: { timezone?: string | null }): string =>
    isTimeZone(occurrence.timezone) ? occurrence.timezone : serverTimeZone();

// A reminder whose moment passed while the server was busy or restarting is
// still sent if it is less than this late; older ones are dropped, not spammed.
const GRACE_MS = 15 * 60 * 1000;

const TITLE_PREFIX: Record<Language, string> = {
    fr: '⏰ Rappel : ',
    en: '⏰ Reminder: ',
    pt: '⏰ Lembrete: ',
    ru: '⏰ Напоминание: ',
    es: '⏰ Recordatorio: ',
    ca: '⏰ Recordatori: ',
    zh: '⏰ 提醒：',
    de: '⏰ Erinnerung: ',
};
const NOW_TEXT: Record<Language, string> = {
    fr: 'Maintenant',
    en: 'Now',
    pt: 'Agora',
    ru: 'Сейчас',
    es: 'Ahora',
    ca: 'Ara',
    zh: '现在',
    de: 'Jetzt',
};
const LOCALE: Record<Language, string> = {
    fr: 'fr-FR', en: 'en-GB', pt: 'pt-BR', ru: 'ru-RU', es: 'es-ES', ca: 'ca-ES', zh: 'zh-CN', de: 'de-DE',
};

const capitalize = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** "In 30 minutes", "In 2 hours", "Tomorrow", "Next week", in the member's language. */
export function describeLeadTime(minutes: number, lang: Language): string {
    if (minutes === 0) return NOW_TEXT[lang];
    const rtf = new Intl.RelativeTimeFormat(LOCALE[lang], { numeric: 'auto' });
    if (minutes % (7 * 24 * 60) === 0) return capitalize(rtf.format(minutes / (7 * 24 * 60), 'week'));
    if (minutes % (24 * 60) === 0) return capitalize(rtf.format(minutes / (24 * 60), 'day'));
    if (minutes % 60 === 0) return capitalize(rtf.format(minutes / 60, 'hour'));
    return capitalize(rtf.format(minutes, 'minute'));
}

/** "Today", "Tomorrow", "In 3 days": how far the day of an all-day event is. */
function describeDay(occurrenceDay: string, today: string, lang: Language): string {
    const [ty, tm, td] = today.split('-').map(Number);
    const [y, m, d] = occurrenceDay.split('-').map(Number);
    const days = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86400000);
    return capitalize(new Intl.RelativeTimeFormat(LOCALE[lang], { numeric: 'auto' }).format(days, 'day'));
}

export function buildReminderTexts(
    occurrence: Pick<Occurrence, 'title' | 'start_time' | 'location' | 'is_all_day' | 'language' | 'timezone'>,
    minutes: number,
    now: Date
): { title: string; body: string } {
    const lang = writingLanguage(occurrence.language);
    const start = String(occurrence.start_time);
    const where = occurrence.location ? ` · ${occurrence.location}` : '';
    const body = occurrence.is_all_day
        ? `${describeDay(start.slice(0, 10), dayInZone(now, zoneOf(occurrence)), lang)}${where}`
        // start_time is 'YYYY-MM-DDTHH:mm:ss' — HH:mm straight from the string.
        : `${describeLeadTime(minutes, lang)} · ${start.slice(11, 16)}${where}`;
    return { title: `${TITLE_PREFIX[lang]}${occurrence.title}`.slice(0, 255), body };
}

/** When a reminder is due: its offset back from the start, or from 09:00 on an all-day event's day. */
export function reminderMoment(occurrence: Pick<Occurrence, 'start_time' | 'is_all_day' | 'timezone'>, minutes: number): Date {
    const start = String(occurrence.start_time);
    const reference = occurrence.is_all_day
        ? `${start.slice(0, 10)}T${String(ALL_DAY_REMINDER_HOUR).padStart(2, '0')}:00:00`
        : start;
    return new Date(instantInZone(reference, zoneOf(occurrence)).getTime() - minutes * 60 * 1000);
}

interface ReminderDelivery {
    account: FamilyAccount;
    title: string;
    body: string;
}

/**
 * Claim the occurrence and insert every in-app notification in ONE transaction.
 * A failure for one recipient rolls back the claim and all the other inserts, so
 * the next pass can retry without leaving a partial family delivery behind.
 * Push stays best-effort after COMMIT, as before: a crash in that small window
 * can lose a push, but can never duplicate the committed in-app notifications.
 */
const claimAndInsertNotifications = async (
    occurrence: Occurrence,
    minutes: number,
    recipients: FamilyAccount[],
    now: Date
): Promise<ReminderDelivery[] | null> => {
    const url = `/calendar?edit=${encodeURIComponent(occurrence.occurrence_id ?? occurrence.id)}`;
    const deliveries = recipients.map((account) => {
        const { title, body } = buildReminderTexts(
            { ...occurrence, language: account.language },
            minutes,
            now
        );
        return { account, title, body };
    });

    return withTransaction(async (tx) => {
        const claimed = await tx.query(
            `INSERT INTO appointment_reminder_log (appointment_id, occurrence_start, minutes_before)
             VALUES ($1, $2, $3)
             ON CONFLICT DO NOTHING
             RETURNING 1`,
            [occurrence.id, String(occurrence.start_time).slice(0, 19), minutes]
        );
        if (claimed.rows.length === 0) return null;

        for (const delivery of deliveries) {
            await tx.query(
                `INSERT INTO notifications (user_id, title, message, type, related_id, url)
                 VALUES ($1, $2, $3, 'appointment_reminder', $4, $5)`,
                [delivery.account.id, delivery.title, delivery.body, occurrence.id, url]
            );
        }
        return deliveries;
    });
};

/** One pass of the scheduler: sends every reminder that is due at `now`. Exported for the tests. */
export async function checkReminders(now: Date = new Date()): Promise<void> {
    // Every occurrence that can have a reminder due now: starting at most four
    // weeks ahead, or up to a day ago (an all-day event's reminders count from
    // 09:00, and a late reminder is still sent within the grace period).
    const from = new Date(now.getTime() - 24 * 60 * 60 * 1000 - GRACE_MS - ZONE_SPREAD_MS);
    const to = new Date(now.getTime() + (MAX_REMINDER_MINUTES + 24 * 60) * 60 * 1000 + ZONE_SPREAD_MS);
    const fromNaive = toLocalNaive(from);
    const toNaive = toLocalNaive(to);

    try {
        const { rows } = await query(
            `SELECT a.id, COALESCE(u.family_owner_id, u.id) AS family_owner_id,
                    a.title, a.start_time, a.end_time, a.location, a.is_all_day, a.family_member_ids,
                    a.reminder_minutes, a.recurrence_frequency, a.recurrence_interval, a.recurrence_until,
                    COALESCE(u.language, 'fr') AS language, u.timezone AS timezone
             FROM appointments a
             JOIN users u ON u.id = a.user_id
             WHERE a.start_time <= $2
               AND (
                    (a.recurrence_frequency = 'none' AND a.start_time >= $1 AND cardinality(a.reminder_minutes) > 0)
                    OR (
                        a.recurrence_frequency <> 'none'
                        AND (a.recurrence_until IS NULL OR a.recurrence_until >= ($1)::date)
                        AND (
                            cardinality(a.reminder_minutes) > 0
                            OR EXISTS (
                                SELECT 1 FROM appointment_recurrence_exceptions e
                                WHERE e.appointment_id = a.id
                                  AND e.occurrence_date >= ($1)::date
                                  AND e.override_data ? 'reminder_minutes'
                            )
                        )
                    )
               )`,
            [fromNaive, toNaive]
        );
        if (rows.length === 0) return;

        const ownerIds = [...new Set(rows.map((row: any) => String(row.family_owner_id)))];
        const directories = await loadFamilyDirectories(ownerIds);

        const recurringIds = rows.filter((r: any) => r.recurrence_frequency !== 'none').map((r: any) => r.id);
        const exceptions = new Map<string, Map<string, any>>();
        if (recurringIds.length > 0) {
            const ex = await query(
                `SELECT appointment_id, occurrence_date, exception_type, override_data
                 FROM appointment_recurrence_exceptions
                 WHERE appointment_id = ANY($1::uuid[])
                   AND occurrence_date BETWEEN ($2)::date AND ($3)::date`,
                [recurringIds, fromNaive.slice(0, 10), toNaive.slice(0, 10)]
            );
            for (const row of ex.rows) {
                const key = String(row.appointment_id);
                if (!exceptions.has(key)) exceptions.set(key, new Map());
                exceptions.get(key)!.set(String(row.occurrence_date).slice(0, 10), row);
            }
        }

        const occurrences = expandRecurringAppointments(rows, fromNaive, toNaive, exceptions) as Occurrence[];
        for (const occurrence of occurrences) {
            try {
                for (const minutes of normalizeReminderMinutes(occurrence.reminder_minutes)) {
                    const due = reminderMoment(occurrence, minutes).getTime();
                    if (!Number.isFinite(due) || due > now.getTime() || due <= now.getTime() - GRACE_MS) continue;

                    const directory = directories.get(occurrence.family_owner_id);
                    if (!directory) {
                        logger.error('reminder.family_not_found', {
                            appointmentId: occurrence.id,
                            familyOwnerId: occurrence.family_owner_id,
                        });
                        continue;
                    }

                    const recipients = recipientsOf(occurrence, directory);
                    if (recipients.length === 0) {
                        // Do not consume the claim: linking the profile during the
                        // grace window can still produce a valid delivery later.
                        logger.debug('reminder.no_recipients', {
                            appointmentId: occurrence.id,
                            minutesBefore: minutes,
                        });
                        continue;
                    }

                    // The claim and all in-app inserts are atomic; overlapping ticks
                    // still produce only one delivery per occurrence and offset.
                    const deliveries = await claimAndInsertNotifications(
                        occurrence,
                        minutes,
                        recipients,
                        now
                    );
                    if (deliveries === null) continue;

                    // The bell and the push open the exact occurrence when the
                    // calendar can resolve it (/calendar?edit=<occurrence_id> for a
                    // recurring series), the master appointment otherwise.
                    const url = `/calendar?edit=${encodeURIComponent(occurrence.occurrence_id ?? occurrence.id)}`;
                    const tag = `reminder-${occurrence.id}-${String(occurrence.start_time).slice(0, 16)}-${minutes}`;
                    for (const delivery of deliveries) {
                        await sendPushToUser(delivery.account.id, {
                            title: delivery.title,
                            body: delivery.body,
                            url,
                            tag,
                        });
                    }
                    logger.info('reminder.sent', {
                        appointmentId: occurrence.id,
                        minutesBefore: minutes,
                        recipients: deliveries.length,
                    });
                }
            } catch (err) {
                // A broken occurrence must not starve the other families/occurrences.
                // Its rolled-back claim can be retried on the next scheduler pass.
                logger.error('reminder.occurrence_error', {
                    appointmentId: occurrence.id,
                    occurrenceId: occurrence.occurrence_id ?? null,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }
    } catch (err) {
        logger.error('reminder.scheduler_error', {
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

async function pruneReminderLog(): Promise<void> {
    try {
        await query("DELETE FROM appointment_reminder_log WHERE sent_at < now() - interval '60 days'");
    } catch (err) {
        logger.error('reminder.prune_error', { error: err instanceof Error ? err.message : String(err) });
    }
}

export function startReminderScheduler(): void {
    const tz = serverTimeZone();

    // Run every minute
    cron.schedule('* * * * *', () => {
        void checkReminders();
    }, { timezone: tz });
    cron.schedule('17 3 * * *', () => {
        void pruneReminderLog();
    }, { timezone: tz });
    // Birthdays: a notice on the morning of the day, on each family's clocks.
    cron.schedule('*/10 * * * *', () => {
        void checkBirthdays();
    }, { timezone: tz });

    logger.info('reminder.scheduler_started', { timezone: tz });
}
