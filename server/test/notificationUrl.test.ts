import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { createNotification } from '../src/lib/notifications';
import { checkBirthdays } from '../src/lib/birthdays';
import { checkReminders } from '../src/lib/reminderScheduler';
import { forkMigrations } from '../src/migrations/forkRegistry';
import { validateRegistry } from '../src/migrations/runner';
import { forgetFamilyTimeZones, naiveInZone } from '../src/lib/timeZone';

// snax/0007-notifications-url: a notification persists the in-app path it
// opens, so the bell leads to the exact target instead of a generic page.
// Client side, lib/notificationRoute.ts honours only a safe internal URL
// ('/' but not '//') and falls back to the type-based route when url is NULL.

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    forgetFamilyTimeZones();
    parent = await registerWithPassword('parent@example.org');
    // Through the API, not a raw UPDATE: the route invalidates the zone cache.
    await request(app).put('/api/auth/timezone').set(bearer(parent.token)).send({ timezone: 'UTC' });
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const notificationUrls = async (type: string) => (await query(
    'SELECT url FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at',
    [parent.user.id, type],
)).rows.map((row: { url: string | null }) => row.url);

describe('the migration', () => {
    it('is registered in the fork namespace and the registry stays valid', () => {
        expect(() => validateRegistry(forkMigrations)).not.toThrow();
        expect(forkMigrations.map((migration) => migration.id)).toContain('snax/0007-notifications-url');
    });
});

describe('createNotification', () => {
    it('persists the url it is given', async () => {
        await createNotification({
            userId: parent.user.id,
            title: 'Test',
            message: 'Body',
            type: 'family_join_request',
            url: '/family',
        });
        expect(await notificationUrls('family_join_request')).toEqual(['/family']);
    });

    it('persists NULL when no url is chosen, and the API returns the column', async () => {
        await createNotification({
            userId: parent.user.id,
            title: 'Test',
            message: 'Body',
            type: 'task_reminder',
        });
        expect(await notificationUrls('task_reminder')).toEqual([null]);

        const listed = await request(app).get('/api/notifications').set(bearer(parent.token));
        expect(listed.status).toBe(200);
        expect(listed.body.data[0]).toMatchObject({ title: 'Test', url: null });
    });
});

describe('the birthday notice', () => {
    it('links to the exact birthday occurrence on the calendar', async () => {
        const memberId = (await query(
            "INSERT INTO family_members (user_id, name, color, birth_date) VALUES ($1, 'Zoé', '#16A34A', '2018-06-14') RETURNING id",
            [parent.user.id],
        )).rows[0].id as string;

        // 09:00 UTC on the birthday, inside the 08:00-20:00 notice window.
        await checkBirthdays(new Date('2026-06-14T09:00:00Z'));

        // A birthday's occurrence id is 'birthday-<memberId>-<year>' (see
        // birthdayAppointments); the calendar resolves ?edit= against it.
        expect(await notificationUrls('birthday')).toEqual([
            `/calendar?edit=${encodeURIComponent(`birthday-${memberId}-2026`)}`,
        ]);
    });
});

describe('the appointment reminder', () => {
    const createAppointment = async (body: Record<string, unknown>): Promise<{ id: string }> => {
        const res = await request(app).post('/api/appointments').set(bearer(parent.token)).send(body);
        expect(res.status).toBe(200);
        return res.body.data as { id: string };
    };

    it('links a one-off reminder to the master appointment', async () => {
        const now = new Date();
        // Due 30 minutes before a start 29 minutes from now: sent within the grace.
        const start = naiveInZone(new Date(now.getTime() + 29 * 60_000), 'UTC');
        const appointment = await createAppointment({
            title: 'Dentist',
            start_time: start,
            reminder_minutes: [30],
        });

        await checkReminders(now);

        expect(await notificationUrls('appointment_reminder')).toEqual([
            `/calendar?edit=${appointment.id}`,
        ]);
    });

    it('links a recurring reminder to the precise occurrence, not only the master', async () => {
        const now = new Date();
        const start = naiveInZone(new Date(now.getTime() + 29 * 60_000), 'UTC');
        const appointment = await createAppointment({
            title: 'Weekly sync',
            start_time: start,
            reminder_minutes: [30],
            recurrence_frequency: 'weekly',
            recurrence_interval: 1,
        });

        await checkReminders(now);

        // Expanded occurrences carry occurrence_id '<id>:<YYYY-MM-DD>'; the
        // later occurrences of the series are not due yet, so exactly one row.
        const occurrenceId = `${appointment.id}:${start.slice(0, 10)}`;
        expect(await notificationUrls('appointment_reminder')).toEqual([
            `/calendar?edit=${encodeURIComponent(occurrenceId)}`,
        ]);
    });
});
