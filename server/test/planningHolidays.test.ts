import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { forkMigrations } from '../src/migrations/forkRegistry';

// Lot V (snax/0002): schedule_entries carry a holiday_scope trio
// ('always' | 'term_only' | 'holidays_only') and a skip_public_holidays flag.
// These tests pin the API contract of the two fields on the planning routes:
// migration defaults, POST/bulk/PUT validation, partial-update semantics,
// the GET shape and family isolation.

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
        [parent.user.id]
    );
    memberId = member.rows[0].id as string;
});

const createEntry = (body: Record<string, unknown> = {}) =>
    request(app).post('/api/planning').set(bearer(parent.token)).send({
        family_member_ids: [memberId],
        schedule_type: 'activity',
        title: 'Piano',
        day_of_week: 3,
        start_time: '17:00',
        end_time: '18:00',
        ...body,
    });

const getEntries = (token: string = parent.token) =>
    request(app).get('/api/planning').set(bearer(token));

describe('migration snax/0002', () => {
    it('is registered in the fork registry with both columns', () => {
        const migration = forkMigrations.find((m) => m.id === 'snax/0002-planning-holiday-scope');
        expect(migration).toBeDefined();
        const sql = migration!.statements.join('\n');
        expect(sql).toContain('holiday_scope');
        expect(sql).toContain('skip_public_holidays');
    });

    it("defaults an old-style INSERT to 'always'/false", async () => {
        // A row written without the new columns, like every client before Lot V.
        const inserted = await query(
            `INSERT INTO schedule_entries (user_id, family_member_id, schedule_type, title, day_of_week, start_time, end_time)
             VALUES ($1, $2, 'school', 'Old style', 5, '08:00', '09:00')
             RETURNING id, holiday_scope, skip_public_holidays`,
            [parent.user.id, memberId]
        );
        expect(inserted.rows[0].holiday_scope).toBe('always');
        expect(inserted.rows[0].skip_public_holidays).toBe(false);

        // ... and the API exposes those defaults on the row.
        const listed = await getEntries();
        const row = listed.body.data.find((e: any) => e.id === inserted.rows[0].id);
        expect(row.holiday_scope).toBe('always');
        expect(row.skip_public_holidays).toBe(false);
    });
});

describe('POST /api/planning — holiday fields', () => {
    it("defaults to 'always'/false when the fields are absent", async () => {
        const created = await createEntry();
        expect(created.status).toBe(200);
        expect(created.body.data.holiday_scope).toBe('always');
        expect(created.body.data.skip_public_holidays).toBe(false);
    });

    it('roundtrips each scope of the trio with the skip flag', async () => {
        const scopes = ['always', 'term_only', 'holidays_only'];
        for (const [index, scope] of scopes.entries()) {
            // Distinct days so the three entries cannot overlap.
            const created = await createEntry({
                day_of_week: index + 1,
                holiday_scope: scope,
                skip_public_holidays: true,
            });
            expect(created.status).toBe(200);
            expect(created.body.data.holiday_scope).toBe(scope);
            expect(created.body.data.skip_public_holidays).toBe(true);
        }

        const listed = await getEntries();
        expect(listed.body.data).toHaveLength(3);
        for (const [index, scope] of scopes.entries()) {
            const row = listed.body.data.find((e: any) => e.day_of_week === index + 1);
            expect(row.holiday_scope).toBe(scope);
            expect(row.skip_public_holidays).toBe(true);
        }
    });

    it('rejects an invalid holiday_scope with 400 and creates nothing', async () => {
        for (const bad of ['bogus', 'Always', '', 42, null]) {
            const res = await createEntry({ holiday_scope: bad });
            expect(res.status).toBe(400);
            expect(res.body.error).toMatch(/holiday_scope/);
        }
        expect((await getEntries()).body.data).toHaveLength(0);
    });

    it('rejects a non-boolean skip_public_holidays with 400 and creates nothing', async () => {
        for (const bad of ['yes', 1, 0, null]) {
            const res = await createEntry({ skip_public_holidays: bad });
            expect(res.status).toBe(400);
            expect(res.body.error).toMatch(/skip_public_holidays/);
        }
        expect((await getEntries()).body.data).toHaveLength(0);
    });
});

describe('PUT /api/planning/:id — holiday fields', () => {
    it('keeps the stored values when the fields are absent', async () => {
        const created = await createEntry({ holiday_scope: 'term_only', skip_public_holidays: true });
        const id = created.body.data.id as string;

        const updated = await request(app)
            .put(`/api/planning/${id}`)
            .set(bearer(parent.token))
            .send({ title: 'Piano avancé' });
        expect(updated.status).toBe(200);
        expect(updated.body.data.holiday_scope).toBe('term_only');
        expect(updated.body.data.skip_public_holidays).toBe(true);
    });

    it('updates each field explicitly while the other is preserved', async () => {
        const created = await createEntry({ holiday_scope: 'term_only', skip_public_holidays: true });
        const id = created.body.data.id as string;

        const scopeOnly = await request(app)
            .put(`/api/planning/${id}`)
            .set(bearer(parent.token))
            .send({ holiday_scope: 'holidays_only' });
        expect(scopeOnly.status).toBe(200);
        expect(scopeOnly.body.data.holiday_scope).toBe('holidays_only');
        expect(scopeOnly.body.data.skip_public_holidays).toBe(true);

        const skipOnly = await request(app)
            .put(`/api/planning/${id}`)
            .set(bearer(parent.token))
            .send({ skip_public_holidays: false });
        expect(skipOnly.status).toBe(200);
        expect(skipOnly.body.data.holiday_scope).toBe('holidays_only');
        expect(skipOnly.body.data.skip_public_holidays).toBe(false);
    });

    it('rejects invalid provided values with 400 and leaves the row unchanged', async () => {
        const created = await createEntry({ holiday_scope: 'term_only', skip_public_holidays: true });
        const id = created.body.data.id as string;

        const badScope = await request(app)
            .put(`/api/planning/${id}`)
            .set(bearer(parent.token))
            .send({ holiday_scope: 'sometimes' });
        expect(badScope.status).toBe(400);

        const badSkip = await request(app)
            .put(`/api/planning/${id}`)
            .set(bearer(parent.token))
            .send({ skip_public_holidays: 'true' });
        expect(badSkip.status).toBe(400);

        const listed = await getEntries();
        const row = listed.body.data.find((e: any) => e.id === id);
        expect(row.holiday_scope).toBe('term_only');
        expect(row.skip_public_holidays).toBe(true);
    });
});

describe('POST /api/planning/bulk — holiday fields', () => {
    const bulkBody = (body: Record<string, unknown> = {}) => ({
        family_member_ids: [memberId],
        schedule_type: 'study',
        title: 'Devoirs',
        day_of_week_list: [1, 2],
        start_time: '18:00',
        end_time: '19:00',
        ...body,
    });

    const bulk = (body: Record<string, unknown>) =>
        request(app).post('/api/planning/bulk').set(bearer(parent.token)).send(body);

    it('applies scope and skip to every created entry', async () => {
        const res = await bulk(bulkBody({ holiday_scope: 'holidays_only', skip_public_holidays: true }));
        expect(res.status).toBe(200);
        expect(res.body.data.created).toBe(2);
        expect(res.body.data.entries).toHaveLength(2);
        for (const entry of res.body.data.entries) {
            expect(entry.holiday_scope).toBe('holidays_only');
            expect(entry.skip_public_holidays).toBe(true);
        }

        const listed = await getEntries();
        expect(listed.body.data).toHaveLength(2);
        for (const entry of listed.body.data) {
            expect(entry.holiday_scope).toBe('holidays_only');
            expect(entry.skip_public_holidays).toBe(true);
        }
    });

    it("defaults to 'always'/false when the fields are absent", async () => {
        const res = await bulk(bulkBody());
        expect(res.status).toBe(200);
        expect(res.body.data.created).toBe(2);
        for (const entry of res.body.data.entries) {
            expect(entry.holiday_scope).toBe('always');
            expect(entry.skip_public_holidays).toBe(false);
        }
    });

    it('updates the source entry with the provided scope and skip', async () => {
        const created = await createEntry({ day_of_week: 1, start_time: '18:00', end_time: '19:00' });
        const id = created.body.data.id as string;

        const res = await bulk(bulkBody({
            day_of_week_list: [1],
            source_entry_id: id,
            holiday_scope: 'term_only',
            skip_public_holidays: true,
        }));
        expect(res.status).toBe(200);
        expect(res.body.data.updated).toBe(1);
        expect(res.body.data.created).toBe(0);
        expect(res.body.data.entries).toHaveLength(1);
        expect(res.body.data.entries[0].id).toBe(id);
        expect(res.body.data.entries[0].holiday_scope).toBe('term_only');
        expect(res.body.data.entries[0].skip_public_holidays).toBe(true);

        const listed = await getEntries();
        const row = listed.body.data.find((e: any) => e.id === id);
        expect(row.holiday_scope).toBe('term_only');
        expect(row.skip_public_holidays).toBe(true);
    });

    it('rejects invalid holiday fields with 400 and writes nothing', async () => {
        const badScope = await bulk(bulkBody({ holiday_scope: 'bogus' }));
        expect(badScope.status).toBe(400);

        const badSkip = await bulk(bulkBody({ skip_public_holidays: 'yes' }));
        expect(badSkip.status).toBe(400);

        expect((await getEntries()).body.data).toHaveLength(0);
    });
});

describe('GET /api/planning — shape', () => {
    it('includes holiday_scope and skip_public_holidays on every entry', async () => {
        await createEntry({ holiday_scope: 'term_only', skip_public_holidays: true });
        await createEntry({ day_of_week: 5 });

        const listed = await getEntries();
        expect(listed.status).toBe(200);
        expect(listed.body.data).toHaveLength(2);
        for (const entry of listed.body.data) {
            expect(entry).toHaveProperty('holiday_scope');
            expect(entry).toHaveProperty('skip_public_holidays');
        }

        const scoped = listed.body.data.find((e: any) => e.day_of_week === 3);
        expect(scoped.holiday_scope).toBe('term_only');
        expect(scoped.skip_public_holidays).toBe(true);

        const plain = listed.body.data.find((e: any) => e.day_of_week === 5);
        expect(plain.holiday_scope).toBe('always');
        expect(plain.skip_public_holidays).toBe(false);
    });
});

describe('family isolation', () => {
    it("returns 404 when another family touches the entry", async () => {
        const created = await createEntry({ holiday_scope: 'term_only', skip_public_holidays: true });
        const id = created.body.data.id as string;

        const stranger = await registerWithPassword('stranger@example.org');

        const put = await request(app)
            .put(`/api/planning/${id}`)
            .set(bearer(stranger.token))
            .send({ holiday_scope: 'always' });
        expect(put.status).toBe(404);

        const del = await request(app).delete(`/api/planning/${id}`).set(bearer(stranger.token));
        expect(del.status).toBe(404);

        const exception = await request(app)
            .post(`/api/planning/${id}/exceptions`)
            .set(bearer(stranger.token))
            .send({ date: '2026-01-07' });
        expect(exception.status).toBe(404);

        // The stranger's own list does not leak the entry either.
        expect((await getEntries(stranger.token)).body.data).toHaveLength(0);
    });
});
