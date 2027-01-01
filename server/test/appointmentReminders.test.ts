import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { checkReminders } from '../src/lib/reminderScheduler';
import { naiveInZone } from '../src/lib/timeZone';
import {
    setPushSenderForTests,
    type PushPayload,
    type PushSubscriptionTarget,
} from '../src/lib/pushService';

// Appointment reminder recipients: selected family member profiles notify their
// linked accounts; no selected profile notifies every family account. In-app and
// push delivery share the same recipient list, language and occurrence URL.

beforeAll(startSuite);
afterAll(stopSuite);

type Account = { token: string; user: { id: string } };
type NotificationRow = {
    user_id: string;
    title: string;
    message: string;
    related_id: string;
    url: string;
};

let parent: Account;
let pushes: Array<{ target: PushSubscriptionTarget; payload: PushPayload }>;

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
    await query("UPDATE users SET timezone = 'UTC', language = 'fr' WHERE id = $1", [parent.user.id]);
    pushes = [];
    setPushSenderForTests(async (target, payload) => {
        pushes.push({ target, payload });
        return { ok: true };
    });
});

afterEach(() => {
    setPushSenderForTests(null);
});

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

const makeAccount = async (
    email: string,
    role: 'parent' | 'enfant',
    language = 'fr'
): Promise<Account> => {
    const account = await registerWithPassword(email);
    await query(
        `UPDATE users
         SET family_owner_id = $1, role = $2, language = $3, timezone = NULL
         WHERE id = $4`,
        [parent.user.id, role, language, account.user.id]
    );
    return account;
};

const makeMember = async (name: string, linkedUserId: string | null = null): Promise<string> => {
    const result = await query(
        `INSERT INTO family_members (user_id, name, color, linked_user_id)
         VALUES ($1, $2, '#16A34A', $3)
         RETURNING id`,
        [parent.user.id, name, linkedUserId]
    );
    return result.rows[0].id as string;
};

const addSub = async (userId: string, tag: string): Promise<string> => {
    const result = await query(
        `INSERT INTO push_subscriptions (user_id, endpoint, keys)
         VALUES ($1, $2, $3::jsonb)
         RETURNING id`,
        [userId, `https://push.test/${tag}-${userId}`, JSON.stringify({ auth: 'a', p256dh: 'b' })]
    );
    return result.rows[0].id as string;
};

/** Start 29 minutes ahead: its 30-minute reminder is due inside the grace window. */
const createDueAppointment = async (body: Record<string, unknown> = {}) => {
    const now = new Date();
    const start = naiveInZone(new Date(now.getTime() + 29 * 60_000), 'UTC');
    const response = await request(app)
        .post('/api/appointments')
        .set(as(parent.token))
        .send({
            title: 'Dentist',
            start_time: start,
            reminder_minutes: [30],
            ...body,
        });
    expect(response.status).toBe(200);
    return { appointment: response.body.data as { id: string; start_time: string }, now };
};

const notifications = async (): Promise<NotificationRow[]> => {
    const result = await query(
        `SELECT user_id, title, message, related_id, url
         FROM notifications
         WHERE type = 'appointment_reminder'
         ORDER BY created_at, id`
    );
    return result.rows as NotificationRow[];
};

const claimCount = async (): Promise<number> => {
    const result = await query('SELECT count(*)::int AS n FROM appointment_reminder_log');
    return result.rows[0].n as number;
};

const sorted = (values: string[]): string[] => [...values].sort();

describe('appointment reminder recipients', () => {
    it('notifies only accounts linked to selected profiles, in their own language, exactly once', async () => {
        const child = await makeAccount('child@example.org', 'enfant', 'en');
        const other = await makeAccount('other@example.org', 'parent');
        const childMember = await makeMember('Child', child.user.id);
        await makeMember('Parent', parent.user.id);
        await makeMember('Other', other.user.id);
        for (const [account, tag] of [[parent, 'parent'], [child, 'child'], [other, 'other']] as const) {
            await addSub(account.user.id, tag);
        }
        const { appointment, now } = await createDueAppointment({
            family_member_ids: [childMember],
        });

        // Two overlapping scheduler ticks claim the same occurrence concurrently.
        await Promise.all([checkReminders(now), checkReminders(now)]);

        const rows = await notifications();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            user_id: child.user.id,
            related_id: appointment.id,
            url: `/calendar?edit=${appointment.id}`,
        });
        expect(rows[0].title).toContain('Reminder');
        expect(rows[0].title).not.toContain('Rappel');
        expect(pushes).toHaveLength(1);
        expect(pushes[0].target).toMatchObject({
            userId: child.user.id,
            familyOwnerId: parent.user.id,
        });
        expect(pushes[0].payload).toMatchObject({
            userId: child.user.id,
            familyOwnerId: parent.user.id,
            url: `/calendar?edit=${appointment.id}`,
            tag: `reminder-${appointment.id}-${String(appointment.start_time).slice(0, 16)}-30`,
        });

        await checkReminders(now);
        expect(await notifications()).toHaveLength(1);
        expect(pushes).toHaveLength(1);
        expect(await claimCount()).toBe(1);
    });

    it('notifies every family account when nobody is selected, including children and accounts without push', async () => {
        const child = await makeAccount('child@example.org', 'enfant', 'es');
        const other = await makeAccount('other@example.org', 'parent', 'de');
        const outsider = await registerWithPassword('outsider@example.org');
        await addSub(parent.user.id, 'parent');
        await addSub(child.user.id, 'child');
        await addSub(outsider.user.id, 'outsider');
        // The other parent deliberately has no subscription: its in-app row remains due.
        const { now } = await createDueAppointment({
            title: 'Family brunch',
            family_member_ids: [],
        });

        await checkReminders(now);

        const rows = await notifications();
        expect(sorted(rows.map((row) => row.user_id))).toEqual(
            sorted([parent.user.id, child.user.id, other.user.id])
        );
        expect(rows.find((row) => row.user_id === child.user.id)?.title).toContain('Recordatorio');
        expect(rows.find((row) => row.user_id === other.user.id)?.title).toContain('Erinnerung');
        expect(sorted(pushes.map((push) => push.target.userId))).toEqual(
            sorted([parent.user.id, child.user.id])
        );
        expect(rows.some((row) => row.user_id === outsider.user.id)).toBe(false);
        expect(pushes.some((push) => push.target.userId === outsider.user.id)).toBe(false);

        await checkReminders(now);
        expect(await notifications()).toHaveLength(3);
        expect(pushes).toHaveLength(2);
    });

    it('keeps recipient directories isolated when two families are due in the same pass', async () => {
        const child = await makeAccount('child@example.org', 'enfant');
        const otherOwner = await registerWithPassword('other-owner@example.org');
        await query("UPDATE users SET timezone = 'UTC' WHERE id = $1", [otherOwner.user.id]);
        const otherChild = await registerWithPassword('other-child@example.org');
        await query(
            `UPDATE users
             SET family_owner_id = $1, role = 'enfant', timezone = NULL
             WHERE id = $2`,
            [otherOwner.user.id, otherChild.user.id]
        );
        const { appointment: ownAppointment, now } = await createDueAppointment({
            title: 'Own family',
            family_member_ids: [],
        });
        const otherResponse = await request(app)
            .post('/api/appointments')
            .set(as(otherOwner.token))
            .send({
                title: 'Other family',
                start_time: ownAppointment.start_time,
                reminder_minutes: [30],
                family_member_ids: [],
            });
        expect(otherResponse.status).toBe(200);
        const otherAppointment = otherResponse.body.data as { id: string };

        await checkReminders(now);

        const rows = await notifications();
        expect(rows).toHaveLength(4);
        expect(sorted(rows.filter((row) => row.related_id === ownAppointment.id).map((row) => row.user_id)))
            .toEqual(sorted([parent.user.id, child.user.id]));
        expect(sorted(rows.filter((row) => row.related_id === otherAppointment.id).map((row) => row.user_id)))
            .toEqual(sorted([otherOwner.user.id, otherChild.user.id]));
    });

    it('does not fall back when a selected profile is unlinked, and accepts a link created during grace', async () => {
        const child = await makeAccount('child@example.org', 'enfant');
        await makeMember('Child', child.user.id); // linked, but not selected
        const unlinkedMember = await makeMember('Unlinked profile');
        await addSub(parent.user.id, 'parent');
        await addSub(child.user.id, 'child');
        const { now } = await createDueAppointment({
            family_member_ids: [unlinkedMember],
        });

        await checkReminders(now);
        expect(await notifications()).toEqual([]);
        expect(pushes).toEqual([]);
        expect(await claimCount()).toBe(0); // no irreversible claim without a recipient

        await query(
            'UPDATE family_members SET linked_user_id = $1 WHERE id = $2',
            [parent.user.id, unlinkedMember]
        );
        await checkReminders(now);
        const rows = await notifications();
        expect(rows).toHaveLength(1);
        expect(rows[0].user_id).toBe(parent.user.id);
        expect(pushes).toHaveLength(1);
        expect(pushes[0].target.userId).toBe(parent.user.id);
        expect(await claimCount()).toBe(1);

        await checkReminders(now);
        expect(await notifications()).toHaveLength(1);
        expect(pushes).toHaveLength(1);
    });

    it('fails closed for malformed selected participants in an occurrence override', async () => {
        const child = await makeAccount('child@example.org', 'enfant');
        await addSub(parent.user.id, 'parent');
        await addSub(child.user.id, 'child');
        const { appointment, now } = await createDueAppointment({
            family_member_ids: [],
            recurrence_frequency: 'weekly',
            recurrence_interval: 1,
        });
        const occurrenceDate = String(appointment.start_time).slice(0, 10);
        // Same shape a corrupted/portable import can leave in override_data.
        await query(
            `INSERT INTO appointment_recurrence_exceptions
                (appointment_id, occurrence_date, exception_type, override_data)
             VALUES ($1, $2::date, 'override', $3::jsonb)`,
            [appointment.id, occurrenceDate, JSON.stringify({ family_member_ids: [null] })]
        );

        await checkReminders(now);

        expect(await notifications()).toEqual([]);
        expect(pushes).toEqual([]);
        expect(await claimCount()).toBe(0);
    });

    it('keeps the selected recipients and precise URL on a recurring occurrence', async () => {
        const child = await makeAccount('child@example.org', 'enfant');
        const childMember = await makeMember('Child', child.user.id);
        await makeMember('Parent', parent.user.id);
        await addSub(parent.user.id, 'parent');
        await addSub(child.user.id, 'child');
        const { appointment, now } = await createDueAppointment({
            title: 'Weekly sync',
            family_member_ids: [childMember],
            recurrence_frequency: 'weekly',
            recurrence_interval: 1,
        });

        await checkReminders(now);

        const occurrenceId = `${appointment.id}:${String(appointment.start_time).slice(0, 10)}`;
        const url = `/calendar?edit=${encodeURIComponent(occurrenceId)}`;
        const rows = await notifications();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ user_id: child.user.id, url });
        expect(pushes).toHaveLength(1);
        expect(pushes[0].payload.url).toBe(url);
    });

    it('uses the participant override of a recurring occurrence instead of the series default', async () => {
        const child = await makeAccount('child@example.org', 'enfant');
        const parentMember = await makeMember('Parent', parent.user.id);
        const childMember = await makeMember('Child', child.user.id);
        await addSub(parent.user.id, 'parent');
        await addSub(child.user.id, 'child');
        const { appointment, now } = await createDueAppointment({
            family_member_ids: [childMember],
            recurrence_frequency: 'weekly',
            recurrence_interval: 1,
        });
        const occurrenceDate = String(appointment.start_time).slice(0, 10);
        const overridden = await request(app)
            .put(`/api/appointments/${appointment.id}/occurrences/${occurrenceDate}`)
            .set(as(parent.token))
            .send({ family_member_ids: [parentMember] });
        expect(overridden.status).toBe(200);

        await checkReminders(now);

        const rows = await notifications();
        expect(rows).toHaveLength(1);
        expect(rows[0].user_id).toBe(parent.user.id);
        expect(pushes).toHaveLength(1);
        expect(pushes[0].target.userId).toBe(parent.user.id);
        expect(pushes[0].payload.url).toBe(rows[0].url);
    });

    it('skips an invalid occurrence date without starving another due appointment', async () => {
        const { appointment: validAppointment, now } = await createDueAppointment({
            title: 'Valid appointment',
            family_member_ids: [],
        });
        const { appointment: poisonedAppointment } = await createDueAppointment({
            title: 'Poisoned occurrence',
            family_member_ids: [],
            recurrence_frequency: 'weekly',
            recurrence_interval: 1,
        });
        const occurrenceDate = String(poisonedAppointment.start_time).slice(0, 10);
        await query(
            `INSERT INTO appointment_recurrence_exceptions
                (appointment_id, occurrence_date, exception_type, override_data)
             VALUES ($1, $2::date, 'override', $3::jsonb)`,
            [poisonedAppointment.id, occurrenceDate, JSON.stringify({ start_time: '!' })]
        );

        await checkReminders(now);

        const rows = await notifications();
        expect(rows).toHaveLength(1);
        expect(rows[0].related_id).toBe(validAppointment.id);
        expect(await claimCount()).toBe(1);
    });

    it('rolls back the claim and every in-app insert on failure, then retries the whole family', async () => {
        const child = await makeAccount('child@example.org', 'enfant');
        await addSub(parent.user.id, 'parent');
        await addSub(child.user.id, 'child');
        const { now } = await createDueAppointment({ family_member_ids: [] });

        await query(
            `CREATE OR REPLACE FUNCTION test_fail_appointment_reminder() RETURNS trigger AS $$
             BEGIN RAISE EXCEPTION 'injected appointment notification failure'; END;
             $$ LANGUAGE plpgsql`
        );
        await query(
            `CREATE TRIGGER test_fail_appointment_reminder
             BEFORE INSERT ON notifications
             FOR EACH ROW
             WHEN (NEW.type = 'appointment_reminder' AND NEW.user_id = '${child.user.id}'::uuid)
             EXECUTE FUNCTION test_fail_appointment_reminder()`
        );
        try {
            await checkReminders(now);
            expect(await notifications()).toEqual([]);
            expect(await claimCount()).toBe(0);
            expect(pushes).toEqual([]);
        } finally {
            await query('DROP TRIGGER IF EXISTS test_fail_appointment_reminder ON notifications');
            await query('DROP FUNCTION IF EXISTS test_fail_appointment_reminder()');
        }

        await checkReminders(now);
        expect(sorted((await notifications()).map((row) => row.user_id))).toEqual(
            sorted([parent.user.id, child.user.id])
        );
        expect(await claimCount()).toBe(1);
        expect(sorted(pushes.map((push) => push.target.userId))).toEqual(
            sorted([parent.user.id, child.user.id])
        );

        await checkReminders(now);
        expect(await notifications()).toHaveLength(2);
        expect(pushes).toHaveLength(2);
    });
});
