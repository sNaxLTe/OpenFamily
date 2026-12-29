import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { issueAccessToken } from '../src/lib/authTokens';
import { forkMigrations } from '../src/migrations/forkRegistry';
import { setSchoolHolidayFetcherForTests } from '../src/routes/holidays';
import { loadDisplaySnapshot } from '../src/lib/displaySnapshot';
import { renderDisplayPage } from '../src/lib/displayPage';
import { forgetFamilyTimeZones } from '../src/lib/timeZone';

// Lot V (snax/0002 + snax/0003): school zones, family school-holiday ranges,
// the official calendar import, and the holiday-aware planning/display read.
// Independent end-to-end suite: real database, real HTTP routes (supertest),
// real snapshot loader. The pure helpers have their own unit suites
// (publicHolidays/holidayScope/schoolHolidayImport.test.ts); this file pins
// the contracts those helpers serve: migrations, routes, snapshot, portability.

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };
let memberId: string;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
    const member = await query(
        "INSERT INTO family_members (user_id, name, color) VALUES ($1, 'Zoé', '#16A34A') RETURNING id",
        [parent.user.id],
    );
    memberId = member.rows[0].id as string;
});

afterEach(() => {
    // Never let an injected fetcher leak into another test.
    setSchoolHolidayFetcherForTests();
});

/** Another account of the same family, signed in (child = 'enfant'). */
const familyAccount = async (role: 'parent' | 'enfant', email: string) => {
    const created = await query(
        `INSERT INTO users (email, name, role, family_owner_id) VALUES ($1, 'Member', $2, $3)
         RETURNING id, family_owner_id, token_version`,
        [email, role, parent.user.id],
    );
    return { id: created.rows[0].id as string, token: issueAccessToken(created.rows[0]) };
};

interface RangeSeed {
    start_date: string;
    end_date: string;
    label: string;
    zone: string;
}

const insertRange = (userId: string, range: RangeSeed) =>
    query(
        `INSERT INTO school_holidays (user_id, start_date, end_date, label, zone)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [userId, range.start_date, range.end_date, range.label, range.zone],
    );

const countRanges = async (userId?: string): Promise<number> => {
    const result = userId
        ? await query('SELECT count(*)::int AS n FROM school_holidays WHERE user_id = $1', [userId])
        : await query('SELECT count(*)::int AS n FROM school_holidays');
    return result.rows[0].n as number;
};

const storedZone = async (userId: string): Promise<string> =>
    (await query('SELECT school_zone FROM users WHERE id = $1', [userId])).rows[0].school_zone as string;

describe('Lot V migrations snax/0002 and snax/0003', () => {
    it('are registered in the fork registry', () => {
        const ids = forkMigrations.map((migration) => migration.id);
        expect(ids).toContain('snax/0002-planning-holiday-scope');
        expect(ids).toContain('snax/0003-school-holidays');

        const scope = forkMigrations.find((m) => m.id === 'snax/0002-planning-holiday-scope')!;
        const scopeSql = scope.statements.join('\n');
        expect(scopeSql).toContain('holiday_scope');
        expect(scopeSql).toContain("'always'");
        expect(scopeSql).toContain('skip_public_holidays');

        const school = forkMigrations.find((m) => m.id === 'snax/0003-school-holidays')!;
        const schoolSql = school.statements.join('\n');
        expect(schoolSql).toContain('school_holidays');
        expect(schoolSql).toContain('school_zone');
    });

    it('are recorded as applied in openfamily_schema_migrations', async () => {
        const applied = await query(
            `SELECT id FROM openfamily_schema_migrations
             WHERE id IN ('snax/0002-planning-holiday-scope', 'snax/0003-school-holidays')
             ORDER BY id`,
        );
        expect(applied.rows.map((row: { id: string }) => row.id)).toEqual([
            'snax/0002-planning-holiday-scope',
            'snax/0003-school-holidays',
        ]);
    });

    it("defaults an old-style schedule_entries insert to 'always'/false", async () => {
        // A row written without the Lot V columns, like every client before them.
        const inserted = await query(
            `INSERT INTO schedule_entries (user_id, family_member_id, schedule_type, title, day_of_week, start_time, end_time)
             VALUES ($1, $2, 'school', 'Old style', 5, '08:00', '09:00')
             RETURNING holiday_scope, skip_public_holidays`,
            [parent.user.id, memberId],
        );
        expect(inserted.rows[0].holiday_scope).toBe('always');
        expect(inserted.rows[0].skip_public_holidays).toBe(false);
    });

    it('enforces the holiday_scope trio at the database level', async () => {
        await expect(query(
            `INSERT INTO schedule_entries (user_id, family_member_id, schedule_type, title, day_of_week, start_time, end_time, holiday_scope)
             VALUES ($1, $2, 'school', 'Bad scope', 5, '08:00', '09:00', 'bogus')`,
            [parent.user.id, memberId],
        )).rejects.toThrow();
        expect(
            (await query('SELECT count(*)::int AS n FROM schedule_entries')).rows[0].n,
        ).toBe(0);
    });

    it("defaults users.school_zone to 'B'", async () => {
        const column = await query(
            `SELECT column_default FROM information_schema.columns
             WHERE table_name = 'users' AND column_name = 'school_zone'`,
        );
        expect(column.rows[0].column_default).toMatch(/'B'/);
        // ... and a freshly registered account actually carries it.
        expect(await storedZone(parent.user.id)).toBe('B');
    });

    it('enforces the school_holidays date, zone and uniqueness checks', async () => {
        // end_date before start_date.
        await expect(query(
            `INSERT INTO school_holidays (user_id, start_date, end_date, label, zone)
             VALUES ($1, '2026-11-01', '2026-10-17', 'Inverted', 'B')`,
            [parent.user.id],
        )).rejects.toThrow();
        // A zone outside A/B/C.
        await expect(query(
            `INSERT INTO school_holidays (user_id, start_date, end_date, label, zone)
             VALUES ($1, '2026-10-17', '2026-11-01', 'Bad zone', 'D')`,
            [parent.user.id],
        )).rejects.toThrow();
        // The unique key that makes repeated imports idempotent.
        await insertRange(parent.user.id, {
            start_date: '2026-10-17', end_date: '2026-11-01', label: 'Toussaint', zone: 'B',
        });
        await expect(insertRange(parent.user.id, {
            start_date: '2026-10-17', end_date: '2026-11-01', label: 'Toussaint', zone: 'B',
        })).rejects.toThrow();
        expect(await countRanges()).toBe(1);
    });
});

describe('GET /api/holidays', () => {
    /** Ranges that exercise family, zone and year-overlap filtering. */
    const seedRanges = async () => {
        const uid = parent.user.id;
        await insertRange(uid, { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Vacances de la Toussaint', zone: 'B' });
        await insertRange(uid, { start_date: '2026-12-19', end_date: '2027-01-03', label: 'Vacances de Noël', zone: 'B' });
        await insertRange(uid, { start_date: '2025-12-20', end_date: '2026-01-04', label: 'Vacances de Noël 2025', zone: 'B' });
        // Outside the requested year.
        await insertRange(uid, { start_date: '2027-02-13', end_date: '2027-02-28', label: "Vacances d'Hiver 2027", zone: 'B' });
        // Another zone.
        await insertRange(uid, { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Toussaint zone A', zone: 'A' });
        // Another family.
        const stranger = await registerWithPassword('stranger@example.org');
        await insertRange(stranger.user.id, { start_date: '2026-07-01', end_date: '2026-07-31', label: 'Other family', zone: 'B' });
    };

    it('returns the 11 public holidays of 2026, zone B and only the overlapping family ranges as naive days', async () => {
        await seedRanges();
        const res = await request(app).get('/api/holidays?year=2026').set(bearer(parent.token));
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);

        const data = res.body.data;
        expect(data.zone).toBe('B');
        expect(data.publicHolidays).toHaveLength(11);
        expect(data.publicHolidays).toEqual([
            { date: '2026-01-01', name: "Jour de l'an" },
            { date: '2026-04-06', name: 'Lundi de Pâques' },
            { date: '2026-05-01', name: 'Fête du Travail' },
            { date: '2026-05-08', name: 'Fête de la Victoire 1945' },
            { date: '2026-05-14', name: "Jeudi de l'Ascension" },
            { date: '2026-05-25', name: 'Lundi de Pentecôte' },
            { date: '2026-07-14', name: 'Fête nationale' },
            { date: '2026-08-15', name: 'Assomption' },
            { date: '2026-11-01', name: 'Toussaint' },
            { date: '2026-11-11', name: 'Armistice 1918' },
            { date: '2026-12-25', name: 'Noël' },
        ]);

        // Only this family's zone-B ranges overlapping 2026, sorted by start.
        const ranges = data.schoolHolidays.map((row: Record<string, unknown>) => ({
            start_date: row.start_date,
            end_date: row.end_date,
            label: row.label,
            zone: row.zone,
        }));
        expect(ranges).toEqual([
            { start_date: '2025-12-20', end_date: '2026-01-04', label: 'Vacances de Noël 2025', zone: 'B' },
            { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Vacances de la Toussaint', zone: 'B' },
            { start_date: '2026-12-19', end_date: '2027-01-03', label: 'Vacances de Noël', zone: 'B' },
        ]);
        for (const row of data.schoolHolidays) {
            expect(row.start_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(row.end_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        }
    });

    it('defaults to the current year when year is absent', async () => {
        const res = await request(app).get('/api/holidays').set(bearer(parent.token));
        expect(res.status).toBe(200);
        const year = new Date().getFullYear();
        expect(res.body.data.publicHolidays).toHaveLength(11);
        expect(res.body.data.publicHolidays[0].date).toBe(`${year}-01-01`);
    });

    it('rejects an invalid year with 400', async () => {
        for (const year of ['abc', '2026.5', '1500', '5000', '-2026', '']) {
            const res = await request(app)
                .get(`/api/holidays?year=${encodeURIComponent(year)}`)
                .set(bearer(parent.token));
            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
        }
    });

    it('lets a signed-in child read the family holidays', async () => {
        await seedRanges();
        const child = await familyAccount('enfant', 'child@example.org');
        const res = await request(app).get('/api/holidays?year=2026').set(bearer(child.token));
        expect(res.status).toBe(200);
        expect(res.body.data.zone).toBe('B');
        expect(res.body.data.publicHolidays).toHaveLength(11);
        expect(res.body.data.schoolHolidays.map((row: { label: string }) => row.label))
            .toContain('Vacances de la Toussaint');
    });

    it('requires a session', async () => {
        expect((await request(app).get('/api/holidays?year=2026')).status).toBe(401);
    });
});

describe('PUT /api/holidays/zone', () => {
    it('lets a parent switch the zone and reads it back', async () => {
        const res = await request(app).put('/api/holidays/zone').set(bearer(parent.token)).send({ zone: 'A' });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ zone: 'A' });
        expect(await storedZone(parent.user.id)).toBe('A');

        // The year read now filters on the new zone.
        await insertRange(parent.user.id, { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Toussaint A', zone: 'A' });
        await insertRange(parent.user.id, { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Toussaint B', zone: 'B' });
        const read = await request(app).get('/api/holidays?year=2026').set(bearer(parent.token));
        expect(read.body.data.zone).toBe('A');
        expect(read.body.data.schoolHolidays.map((row: { label: string }) => row.label)).toEqual(['Toussaint A']);

        // The portal spelling 'Zone C' is accepted too.
        const spelled = await request(app).put('/api/holidays/zone').set(bearer(parent.token)).send({ zone: 'Zone C' });
        expect(spelled.status).toBe(200);
        expect(spelled.body.data.zone).toBe('C');
        expect(await storedZone(parent.user.id)).toBe('C');
    });

    it('rejects an invalid zone with 400 and changes nothing', async () => {
        for (const zone of ['D', 'BB', '', 42, null]) {
            const res = await request(app).put('/api/holidays/zone').set(bearer(parent.token)).send({ zone });
            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
        }
        const missing = await request(app).put('/api/holidays/zone').set(bearer(parent.token)).send({});
        expect(missing.status).toBe(400);
        expect(await storedZone(parent.user.id)).toBe('B');
    });

    it('refuses a child account with 403', async () => {
        const child = await familyAccount('enfant', 'child@example.org');
        const res = await request(app).put('/api/holidays/zone').set(bearer(child.token)).send({ zone: 'A' });
        expect(res.status).toBe(403);
        expect(await storedZone(parent.user.id)).toBe('B');
    });
});

describe('manual school holiday ranges', () => {
    const post = (token: string, body: Record<string, unknown>) =>
        request(app).post('/api/holidays/school').set(bearer(token)).send(body);
    const list = (token: string) =>
        request(app).get('/api/holidays/school').set(bearer(token));
    const put = (token: string, id: string, body: Record<string, unknown>) =>
        request(app).put(`/api/holidays/school/${id}`).set(bearer(token)).send(body);
    const del = (token: string, id: string) =>
        request(app).delete(`/api/holidays/school/${id}`).set(bearer(token));

    const validBody = {
        label: 'Vacances de la Toussaint',
        start_date: '2026-10-17',
        end_date: '2026-11-01',
        zone: 'B',
    };

    it('creates a range and reads it back (roundtrip)', async () => {
        const created = await post(parent.token, validBody);
        expect(created.status).toBe(200);
        expect(created.body.success).toBe(true);
        const row = created.body.data;
        expect(row.id).toBeTruthy();
        expect(row).toMatchObject(validBody);
        expect(row.start_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(row.end_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

        const listed = await list(parent.token);
        expect(listed.status).toBe(200);
        expect(listed.body.data).toHaveLength(1);
        expect(listed.body.data[0]).toMatchObject(validBody);
        expect(listed.body.data[0].id).toBe(row.id);
    });

    it("falls back to the family's current zone when zone is absent, and accepts a one-day range", async () => {
        await request(app).put('/api/holidays/zone').set(bearer(parent.token)).send({ zone: 'C' });
        const created = await post(parent.token, {
            label: "Pont de l'Ascension",
            start_date: '2027-05-07',
            end_date: '2027-05-07',
        });
        expect(created.status).toBe(200);
        expect(created.body.data.zone).toBe('C');
        expect(created.body.data.start_date).toBe('2027-05-07');
        expect(created.body.data.end_date).toBe('2027-05-07');
    });

    it('rejects missing, invalid or inverted ranges with 400 and writes nothing', async () => {
        const badBodies: Array<Record<string, unknown>> = [
            { start_date: '2026-10-17', end_date: '2026-11-01', zone: 'B' }, // no label
            { label: '', start_date: '2026-10-17', end_date: '2026-11-01', zone: 'B' },
            { label: '   ', start_date: '2026-10-17', end_date: '2026-11-01', zone: 'B' },
            { label: 'x'.repeat(256), start_date: '2026-10-17', end_date: '2026-11-01', zone: 'B' },
            { label: 'No start', end_date: '2026-11-01', zone: 'B' },
            { label: 'No end', start_date: '2026-10-17', zone: 'B' },
            { label: 'Bad start', start_date: '2026-02-30', end_date: '2026-11-01', zone: 'B' },
            { label: 'Bad start', start_date: '17/10/2026', end_date: '2026-11-01', zone: 'B' },
            { label: 'Bad end', start_date: '2026-10-17', end_date: '2026-13-01', zone: 'B' },
            { label: 'Inverted', start_date: '2026-11-01', end_date: '2026-10-17', zone: 'B' },
            { label: 'Bad zone', start_date: '2026-10-17', end_date: '2026-11-01', zone: 'D' },
        ];
        for (const body of badBodies) {
            const res = await post(parent.token, body);
            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
        }
        expect((await list(parent.token)).body.data).toHaveLength(0);
    });

    it('is idempotent on a duplicate POST', async () => {
        const first = await post(parent.token, validBody);
        const second = await post(parent.token, validBody);
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        expect(second.body.data.id).toBe(first.body.data.id);
        expect((await list(parent.token)).body.data).toHaveLength(1);
    });

    it('PUT partial update preserves the other fields', async () => {
        const created = await post(parent.token, validBody);
        const id = created.body.data.id as string;

        const relabeled = await put(parent.token, id, { label: 'Toussaint (modifié)' });
        expect(relabeled.status).toBe(200);
        expect(relabeled.body.data).toMatchObject({
            label: 'Toussaint (modifié)',
            start_date: '2026-10-17',
            end_date: '2026-11-01',
            zone: 'B',
        });

        const moved = await put(parent.token, id, { start_date: '2026-10-18', zone: 'C' });
        expect(moved.status).toBe(200);
        expect(moved.body.data).toMatchObject({
            label: 'Toussaint (modifié)',
            start_date: '2026-10-18',
            end_date: '2026-11-01',
            zone: 'C',
        });
    });

    it('PUT returns 409 instead of 500 when the edited range duplicates another row', async () => {
        const first = await post(parent.token, validBody);
        const second = await post(parent.token, {
            label: 'Vacances de Noël', start_date: '2026-12-19', end_date: '2027-01-03', zone: 'B',
        });
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);

        const duplicate = await put(parent.token, second.body.data.id, {
            label: validBody.label,
            start_date: validBody.start_date,
            end_date: validBody.end_date,
            zone: validBody.zone,
        });
        expect(duplicate.status).toBe(409);
        expect(duplicate.body.success).toBe(false);
        expect((await list(parent.token)).body.data).toHaveLength(2);
        expect((await list(parent.token)).body.data.map((row: { id: string }) => row.id).sort())
            .toEqual([first.body.data.id, second.body.data.id].sort());
    });

    it('PUT rejects invalid input with 400 and unknown ids with 404, leaving the row unchanged', async () => {
        const created = await post(parent.token, validBody);
        const id = created.body.data.id as string;

        expect((await put(parent.token, id, { end_date: '2026-01-01' })).status).toBe(400); // inverted
        expect((await put(parent.token, id, { zone: 'D' })).status).toBe(400);
        expect((await put(parent.token, id, { start_date: 'not-a-date' })).status).toBe(400);
        expect((await put(parent.token, crypto.randomUUID(), { label: 'X' })).status).toBe(404);
        expect((await put(parent.token, 'not-a-uuid', { label: 'X' })).status).toBe(404);

        const listed = await list(parent.token);
        expect(listed.body.data).toHaveLength(1);
        expect(listed.body.data[0]).toMatchObject(validBody);
    });

    it('DELETE removes the range; unknown or outside-family ids return 404', async () => {
        const created = await post(parent.token, validBody);
        const id = created.body.data.id as string;

        const stranger = await registerWithPassword('stranger@example.org');
        expect((await del(stranger.token, id)).status).toBe(404); // outside family
        expect((await put(stranger.token, id, { label: 'X' })).status).toBe(404); // outside family
        expect((await del(parent.token, crypto.randomUUID())).status).toBe(404); // unknown
        expect((await del(parent.token, 'not-a-uuid')).status).toBe(404); // malformed

        const deleted = await del(parent.token, id);
        expect(deleted.status).toBe(200);
        expect((await list(parent.token)).body.data).toHaveLength(0);
        expect((await del(parent.token, id)).status).toBe(404); // already gone
    });

    it('refuses child writes with 403 on every mutation while reads stay open', async () => {
        const created = await post(parent.token, validBody);
        const id = created.body.data.id as string;
        const child = await familyAccount('enfant', 'child@example.org');

        expect((await post(child.token, validBody)).status).toBe(403);
        expect((await put(child.token, id, { label: 'X' })).status).toBe(403);
        expect((await del(child.token, id)).status).toBe(403);

        // Reads are allowed and the row is untouched.
        const read = await list(child.token);
        expect(read.status).toBe(200);
        expect(read.body.data).toHaveLength(1);
        expect(read.body.data[0]).toMatchObject(validBody);
    });

    it('GET /api/holidays/school lists the family rows only', async () => {
        await post(parent.token, validBody);
        await post(parent.token, {
            label: 'Vacances de Noël', start_date: '2026-12-19', end_date: '2027-01-03', zone: 'B',
        });
        const stranger = await registerWithPassword('stranger@example.org');
        await post(stranger.token, {
            label: 'Stranger range', start_date: '2026-07-01', end_date: '2026-07-31', zone: 'B',
        });

        const mine = await list(parent.token);
        expect(mine.status).toBe(200);
        expect(mine.body.data.map((row: { label: string }) => row.label).sort())
            .toEqual(['Vacances de Noël', 'Vacances de la Toussaint']);

        const theirs = await list(stranger.token);
        expect(theirs.body.data.map((row: { label: string }) => row.label)).toEqual(['Stranger range']);
    });
});

describe('POST /api/holidays/import', () => {
    // Real-shaped rows of the official dataset (data.education.gouv.fr, ODS
    // v2 « fr-en-calendrier-scolaire »): one row per academy, so every holiday
    // appears once per academy of the zone. Samples are the real 2026-2027
    // records of the portal.
    const academyRow = (overrides: Record<string, unknown> = {}) => ({
        description: 'Vacances de la Toussaint',
        population: '-',
        start_date: '2026-10-16T22:00:00+00:00',
        end_date: '2026-11-01T23:00:00+00:00',
        location: 'Reims',
        zones: 'Zone B',
        annee_scolaire: '2026-2027',
        ...overrides,
    });

    const zoneBPayload = {
        total_count: 7,
        results: [
            academyRow({ location: 'Reims' }),
            academyRow({ location: 'Amiens' }),
            academyRow({ location: 'Nancy-Metz' }),
            academyRow({
                description: 'Vacances de Noël', population: 'Élèves',
                start_date: '2026-12-18T23:00:00+00:00', end_date: '2027-01-03T23:00:00+00:00',
                location: 'Aix-Marseille',
            }),
            academyRow({
                description: 'Vacances de Noël', population: 'Élèves',
                start_date: '2026-12-18T23:00:00+00:00', end_date: '2027-01-03T23:00:00+00:00',
                location: 'Strasbourg',
            }),
            academyRow({
                description: "Pont de l'Ascension",
                start_date: '2027-05-06T22:00:00+00:00', end_date: '2027-05-06T22:00:00+00:00',
                location: 'Strasbourg',
            }),
            academyRow({
                description: "Pont de l'Ascension",
                start_date: '2027-05-06T22:00:00+00:00', end_date: '2027-05-06T22:00:00+00:00',
                location: 'Reims',
            }),
        ],
    };

    const zoneAPayload = {
        total_count: 5,
        results: [
            academyRow({ zones: 'Zone A', location: 'Besançon' }),
            academyRow({ zones: 'Zone A', location: 'Bordeaux' }),
            academyRow({ zones: 'Zone A', location: 'Dijon' }),
            academyRow({
                zones: 'Zone A', description: "Vacances d'Hiver",
                start_date: '2027-02-12T23:00:00+00:00', end_date: '2027-02-28T23:00:00+00:00',
                location: 'Lyon',
            }),
            academyRow({
                zones: 'Zone A', description: "Vacances d'Hiver",
                start_date: '2027-02-12T23:00:00+00:00', end_date: '2027-02-28T23:00:00+00:00',
                location: 'Grenoble',
            }),
        ],
    };

    const importCall = (token: string, body: Record<string, unknown>) =>
        request(app).post('/api/holidays/import').set(bearer(token)).send(body);

    const familyRanges = async () =>
        (await query(
            `SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date,
                    to_char(end_date, 'YYYY-MM-DD') AS end_date, label, zone
             FROM school_holidays WHERE user_id = $1
             ORDER BY start_date, label, end_date`,
            [parent.user.id],
        )).rows;

    it('imports deduplicated ranges from real-shaped academy rows and is idempotent on a second call', async () => {
        const asked: string[] = [];
        setSchoolHolidayFetcherForTests(async (url) => {
            asked.push(url);
            return zoneBPayload;
        });

        const first = await importCall(parent.token, { schoolYear: '2026-2027' });
        expect(first.status).toBe(200);
        expect(first.body.data).toEqual({ imported: 3, created: 3, schoolYear: '2026-2027', zone: 'B' });
        expect(asked).toHaveLength(1);
        const url = new URL(asked[0]);
        expect(url.searchParams.get('where')).toBe('annee_scolaire = "2026-2027" AND zones = "Zone B"');

        // Seven academy rows deduplicated into three inclusive Paris-day ranges.
        expect(await familyRanges()).toEqual([
            { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Vacances de la Toussaint', zone: 'B' },
            { start_date: '2026-12-19', end_date: '2027-01-03', label: 'Vacances de Noël', zone: 'B' },
            { start_date: '2027-05-07', end_date: '2027-05-07', label: "Pont de l'Ascension", zone: 'B' },
        ]);

        // Second call: the same ranges already exist, nothing is created again.
        const second = await importCall(parent.token, { schoolYear: '2026-2027' });
        expect(second.status).toBe(200);
        expect(second.body.data).toEqual({ imported: 3, created: 0, schoolYear: '2026-2027', zone: 'B' });
        expect(await countRanges(parent.user.id)).toBe(3);
    });

    it('follows ODS offsets through total_count instead of silently truncating at 100 rows', async () => {
        const asked: string[] = [];
        const firstPage = Array.from({ length: 100 }, (_, index) => academyRow({ location: `Academy ${index}` }));
        const lastRow = academyRow({
            description: 'Vacances de Noël', population: 'Élèves',
            start_date: '2026-12-18T23:00:00+00:00', end_date: '2027-01-03T23:00:00+00:00',
            location: 'Aix-Marseille',
        });
        setSchoolHolidayFetcherForTests(async (url) => {
            asked.push(url);
            const offset = Number(new URL(url).searchParams.get('offset') ?? '0');
            return offset === 0
                ? { total_count: 101, results: firstPage }
                : { total_count: 101, results: [lastRow] };
        });

        const res = await importCall(parent.token, { schoolYear: '2026-2027' });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ imported: 2, created: 2, schoolYear: '2026-2027', zone: 'B' });
        expect(asked).toHaveLength(2);
        expect(new URL(asked[0]).searchParams.get('offset')).toBeNull();
        expect(new URL(asked[1]).searchParams.get('offset')).toBe('100');
        expect(await familyRanges()).toHaveLength(2);
    });

    it('updates the family zone when the import names one', async () => {
        setSchoolHolidayFetcherForTests(async () => zoneAPayload);
        const res = await importCall(parent.token, { schoolYear: '2026-2027', zone: 'A' });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ imported: 2, created: 2, schoolYear: '2026-2027', zone: 'A' });
        expect(await storedZone(parent.user.id)).toBe('A');

        expect(await familyRanges()).toEqual([
            { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Vacances de la Toussaint', zone: 'A' },
            { start_date: '2027-02-13', end_date: '2027-02-28', label: "Vacances d'Hiver", zone: 'A' },
        ]);

        // The year read follows the new zone.
        const read = await request(app).get('/api/holidays?year=2026').set(bearer(parent.token));
        expect(read.body.data.zone).toBe('A');
        expect(read.body.data.schoolHolidays.map((row: { label: string }) => row.label))
            .toEqual(['Vacances de la Toussaint']);
    });

    it('rejects an invalid schoolYear with 400 without calling the fetcher', async () => {
        let calls = 0;
        setSchoolHolidayFetcherForTests(async () => {
            calls += 1;
            return zoneBPayload;
        });
        const badBodies: Array<Record<string, unknown>> = [
            { schoolYear: '2026-2028' },
            { schoolYear: '2026/2027' },
            { schoolYear: 20262027 },
            { schoolYear: '2026-2026' },
            {},
            { schoolYear: null },
        ];
        for (const body of badBodies) {
            const res = await importCall(parent.token, body);
            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
        }
        expect(calls).toBe(0);
        expect(await countRanges()).toBe(0);
        expect(await storedZone(parent.user.id)).toBe('B');
    });

    it('rejects an invalid zone with 400 before fetching', async () => {
        let calls = 0;
        setSchoolHolidayFetcherForTests(async () => {
            calls += 1;
            return zoneBPayload;
        });
        const res = await importCall(parent.token, { schoolYear: '2026-2027', zone: 'D' });
        expect(res.status).toBe(400);
        expect(calls).toBe(0);
        expect(await countRanges()).toBe(0);
        expect(await storedZone(parent.user.id)).toBe('B');
    });

    it('answers 502 and writes nothing when the upstream fetch throws', async () => {
        setSchoolHolidayFetcherForTests(async () => {
            throw new Error('upstream down');
        });
        const res = await importCall(parent.token, { schoolYear: '2026-2027' });
        expect(res.status).toBe(502);
        expect(res.body.success).toBe(false);
        expect(await countRanges()).toBe(0);
        expect(await storedZone(parent.user.id)).toBe('B');
    });

    it('answers 502 and writes nothing on a malformed upstream payload', async () => {
        for (const payload of [
            null,
            'not-an-object',
            { results: 'not-an-array' },
            {},
            { total_count: 2, results: [academyRow()] }, // truncated page: never import a subset
        ]) {
            setSchoolHolidayFetcherForTests(async () => payload);
            const res = await importCall(parent.token, { schoolYear: '2026-2027' });
            expect(res.status).toBe(502);
            expect(res.body.success).toBe(false);
        }
        expect(await countRanges()).toBe(0);
        expect(await storedZone(parent.user.id)).toBe('B');
    });

    it('answers 502 and writes nothing when the payload holds no usable range', async () => {
        // Empty results.
        setSchoolHolidayFetcherForTests(async () => ({ total_count: 0, results: [] }));
        expect((await importCall(parent.token, { schoolYear: '2026-2027' })).status).toBe(502);

        // Rows of another zone or year only: nothing usable for the request.
        setSchoolHolidayFetcherForTests(async () => ({
            total_count: 2,
            results: [
                academyRow({ zones: 'Zone C' }),
                academyRow({ annee_scolaire: '2025-2026' }),
            ],
        }));
        expect((await importCall(parent.token, { schoolYear: '2026-2027' })).status).toBe(502);

        expect(await countRanges()).toBe(0);
        expect(await storedZone(parent.user.id)).toBe('B');
    });

    it('refuses a child account with 403 and never calls the fetcher', async () => {
        let calls = 0;
        setSchoolHolidayFetcherForTests(async () => {
            calls += 1;
            return zoneBPayload;
        });
        const child = await familyAccount('enfant', 'child@example.org');
        const res = await importCall(child.token, { schoolYear: '2026-2027' });
        expect(res.status).toBe(403);
        expect(calls).toBe(0);
        expect(await countRanges()).toBe(0);
    });
});

describe('loadDisplaySnapshot — holiday-aware planning and banners', () => {
    /**
     * Seeds a family whose week holds every scope/skip combination on two
     * days: Tuesday 2026-07-14 (Fête nationale, inside the summer range) and
     * Thursday 2026-09-03 (a plain term day).
     */
    const seedSnapshotFamily = async () => {
        const uid = parent.user.id;
        await query("UPDATE users SET timezone = 'Europe/Paris' WHERE id = $1", [uid]);
        forgetFamilyTimeZones();

        // A zone-B range covering mid-July, a zone-B range outside the
        // snapshot window, and a zone-A range over the same July days.
        await insertRange(uid, { start_date: '2026-07-13', end_date: '2026-07-20', label: "Vacances d'été", zone: 'B' });
        await insertRange(uid, { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Vacances de la Toussaint', zone: 'B' });
        await insertRange(uid, { start_date: '2026-07-14', end_date: '2026-07-15', label: 'Range zone A', zone: 'A' });

        const entry = (title: string, dayOfWeek: number, scope: string, skip: boolean, start: string) =>
            query(
                `INSERT INTO schedule_entries
                     (user_id, family_member_id, schedule_type, title, day_of_week, start_time, end_time, holiday_scope, skip_public_holidays)
                 VALUES ($1, $2, 'activity', $3, $4, $5, '11:00', $6, $7)`,
                [uid, memberId, title, dayOfWeek, start, scope, skip],
            );

        // Tuesday 2026-07-14 (ISO weekday 2): public holiday inside a school range.
        await entry('Always plain', 2, 'always', false, '08:00');
        await entry('Always skip public', 2, 'always', true, '08:30');
        await entry('Term only', 2, 'term_only', false, '09:00');
        await entry('Term only skip', 2, 'term_only', true, '09:30');
        await entry('Holidays only', 2, 'holidays_only', false, '10:00');
        await entry('Holidays only skip', 2, 'holidays_only', true, '10:30');
        await entry('Other weekday control', 3, 'always', false, '08:00');

        // Thursday 2026-09-03 (ISO weekday 4): plain term day, no public holiday.
        await entry('Term day always', 4, 'always', false, '08:00');
        await entry('Term day always skip', 4, 'always', true, '08:30');
        await entry('Term day term only', 4, 'term_only', false, '09:00');
        await entry('Term day holidays only', 4, 'holidays_only', false, '09:30');
        await entry('Term day holidays only skip', 4, 'holidays_only', true, '10:00');
    };

    it('on a public holiday inside a school range: only active entries appear and banners carry the raw labels', async () => {
        await seedSnapshotFamily();
        // 10:00 UTC = 12:00 in Europe/Paris (UTC+2 in July): same calendar day.
        const snapshot = await loadDisplaySnapshot(parent.user.id, new Date('2026-07-14T10:00:00Z'));

        expect(snapshot.today).toBe('2026-07-14');
        expect(snapshot.tomorrow).toBe('2026-07-15');

        // Raw official labels for the text-only banners, today and tomorrow.
        expect(snapshot.schoolHolidayLabels.today).toEqual(["Vacances d'été"]);
        expect(snapshot.schoolHolidayLabels.tomorrow).toEqual(["Vacances d'été"]);
        expect(snapshot.publicHolidayNames.today).toEqual(['Fête nationale']);
        expect(snapshot.publicHolidayNames.tomorrow).toEqual([]);

        // Suspended (public or school) and other-weekday entries disappear.
        expect(snapshot.planning.map((row) => row.title).sort()).toEqual(['Always plain', 'Holidays only']);
    });

    it('renders e-ink holiday notices as escaped text, never as label HTML', async () => {
        await seedSnapshotFamily();
        await query(
            'UPDATE school_holidays SET label = $1 WHERE user_id = $2',
            ['<img src=x onerror=alert(1)>', parent.user.id],
        );
        const snapshot = await loadDisplaySnapshot(parent.user.id, new Date('2026-07-14T10:00:00Z'));
        const html = renderDisplayPage(snapshot, {
            language: 'fr', locale: 'fr-FR', sections: ['planning'], refreshSeconds: 0, scale: 1,
        });
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('Vacances scolaires');
        expect(html).toContain('Jour férié');
    });

    it('on a plain term day: holidays_only entries are outside scope and the skip flag is inert', async () => {
        await seedSnapshotFamily();
        const snapshot = await loadDisplaySnapshot(parent.user.id, new Date('2026-09-03T10:00:00Z'));

        expect(snapshot.today).toBe('2026-09-03');
        expect(snapshot.tomorrow).toBe('2026-09-04');
        expect(snapshot.schoolHolidayLabels.today).toEqual([]);
        expect(snapshot.schoolHolidayLabels.tomorrow).toEqual([]);
        expect(snapshot.publicHolidayNames.today).toEqual([]);
        expect(snapshot.publicHolidayNames.tomorrow).toEqual([]);

        expect(snapshot.planning.map((row) => row.title).sort()).toEqual([
            'Term day always',
            'Term day always skip',
            'Term day term only',
        ]);
    });
});

describe('portable export/import of the Lot V data', () => {
    const seedPortableFamily = async (scope: string) => {
        const uid = parent.user.id;
        await request(app).put('/api/holidays/zone').set(bearer(parent.token)).send({ zone: 'C' });
        await insertRange(uid, {
            start_date: '2026-10-17', end_date: '2026-11-01', label: 'Vacances de la Toussaint', zone: 'B',
        });
        await query(
            `INSERT INTO schedule_entries
                 (user_id, family_member_id, schedule_type, title, day_of_week, start_time, end_time, holiday_scope, skip_public_holidays)
             VALUES ($1, $2, 'school', 'Piano', 3, '17:00', '18:00', $3, true)`,
            [uid, memberId, scope],
        );
    };

    it('GET /api/data/export includes school_holidays, the schedule holiday fields and family_settings.school_zone', async () => {
        await seedPortableFamily('term_only');
        const exported = await request(app).get('/api/data/export').set(bearer(parent.token));
        expect(exported.status).toBe(200);
        const data = exported.body.data;
        expect(data.format).toBe('openfamily-portable');

        expect(data.family_settings.school_zone).toBe('C');

        expect(data.school_holidays).toHaveLength(1);
        expect(data.school_holidays[0]).toMatchObject({
            start_date: '2026-10-17',
            end_date: '2026-11-01',
            label: 'Vacances de la Toussaint',
            zone: 'B',
        });
        expect(data.school_holidays[0].start_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(data.school_holidays[0].end_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

        expect(data.schedule_entries).toHaveLength(1);
        expect(data.schedule_entries[0]).toMatchObject({
            title: 'Piano',
            holiday_scope: 'term_only',
            skip_public_holidays: true,
        });
    });

    it('restores them into a fresh family through /api/data/import', async () => {
        await seedPortableFamily('holidays_only');
        const exported = await request(app).get('/api/data/export').set(bearer(parent.token));
        expect(exported.status).toBe(200);

        // The file is read by another server: there, these rows do not exist
        // yet. The import preserves row ids and skips conflicts, so the
        // same-database stand-in removes the source rows first (deleting the
        // member cascades to its schedule entries), like test/pantry.test.ts.
        await query('DELETE FROM school_holidays WHERE user_id = $1', [parent.user.id]);
        await query('DELETE FROM family_members WHERE user_id = $1', [parent.user.id]);

        const fresh = await registerWithPassword('fresh@example.org');
        const imported = await request(app)
            .post('/api/data/import')
            .set(bearer(fresh.token))
            .send(exported.body.data);
        expect(imported.status).toBe(200);
        expect(imported.body.success).toBe(true);

        // The school ranges survived, owned by the fresh family.
        const ranges = await query(
            `SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date,
                    to_char(end_date, 'YYYY-MM-DD') AS end_date, label, zone
             FROM school_holidays WHERE user_id = $1`,
            [fresh.user.id],
        );
        expect(ranges.rows).toEqual([
            { start_date: '2026-10-17', end_date: '2026-11-01', label: 'Vacances de la Toussaint', zone: 'B' },
        ]);

        // The schedule entry kept its holiday fields.
        const entries = await query(
            'SELECT title, holiday_scope, skip_public_holidays FROM schedule_entries WHERE user_id = $1',
            [fresh.user.id],
        );
        expect(entries.rows).toEqual([
            { title: 'Piano', holiday_scope: 'holidays_only', skip_public_holidays: true },
        ]);

        // The family settings followed too.
        expect(await storedZone(fresh.user.id)).toBe('C');

        // And the fresh family's API serves the imported range.
        const listed = await request(app).get('/api/holidays/school').set(bearer(fresh.token));
        expect(listed.status).toBe(200);
        expect(listed.body.data).toHaveLength(1);
        expect(listed.body.data[0].label).toBe('Vacances de la Toussaint');
    });

    it('drops malformed Lot V rows and defaults invalid new schedule fields without aborting the import', async () => {
        await seedPortableFamily('term_only');
        const exported = await request(app).get('/api/data/export').set(bearer(parent.token));
        expect(exported.status).toBe(200);
        const data = exported.body.data;
        data.schedule_entries[0].holiday_scope = 'bogus';
        data.schedule_entries[0].skip_public_holidays = 'yes';
        const valid = data.school_holidays[0];
        data.school_holidays.push(
            { ...valid, id: crypto.randomUUID(), label: 'Bad zone', zone: 'D' },
            { ...valid, id: crypto.randomUUID(), label: 'Bad date', start_date: '2026-02-30' },
            { ...valid, id: crypto.randomUUID(), label: 'Inverted', start_date: '2026-11-02', end_date: '2026-11-01' },
            { ...valid, id: 'not-a-uuid', label: 'Bad id' },
        );

        await query('DELETE FROM school_holidays WHERE user_id = $1', [parent.user.id]);
        await query('DELETE FROM family_members WHERE user_id = $1', [parent.user.id]);
        const fresh = await registerWithPassword('fresh-defensive@example.org');
        const imported = await request(app).post('/api/data/import').set(bearer(fresh.token)).send(data);
        expect(imported.status).toBe(200);
        expect(imported.body.success).toBe(true);

        const ranges = await query('SELECT label FROM school_holidays WHERE user_id = $1', [fresh.user.id]);
        expect(ranges.rows).toEqual([{ label: 'Vacances de la Toussaint' }]);
        const entries = await query(
            'SELECT holiday_scope, skip_public_holidays FROM schedule_entries WHERE user_id = $1',
            [fresh.user.id],
        );
        expect(entries.rows).toEqual([{ holiday_scope: 'always', skip_public_holidays: false }]);
    });
});
