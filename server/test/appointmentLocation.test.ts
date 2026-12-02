import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { LocationTooLongError, MAX_LOCATION_LENGTH, normalizeLocation } from '../src/lib/normalize';

// H3: the appointment "location" is free text — trimmed, capped at 500 chars
// (400 beyond), null/'' clears it, absent leaves it unchanged (PUT), and it
// rides along in GET unchanged.

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const create = (body: Record<string, unknown>) =>
    request(app).post('/api/appointments').set(bearer(parent.token)).send({ title: 'Dentiste', start_time: '2026-12-10T09:00:00', ...body });
const getAll = () => request(app).get('/api/appointments').set(bearer(parent.token));

describe('normalizeLocation (pure)', () => {
    it('trims, maps empty/null to null, keeps undefined as undefined', () => {
        expect(normalizeLocation('  12 rue des Lilas  ')).toBe('12 rue des Lilas');
        expect(normalizeLocation('   ')).toBeNull();
        expect(normalizeLocation(null)).toBeNull();
        expect(normalizeLocation(undefined)).toBeUndefined();
        expect(normalizeLocation(42 as unknown)).toBeNull();
    });
    it('rejects beyond 500 chars', () => {
        expect(() => normalizeLocation('a'.repeat(MAX_LOCATION_LENGTH))).not.toThrow();
        expect(() => normalizeLocation('a'.repeat(MAX_LOCATION_LENGTH + 1))).toThrow(LocationTooLongError);
    });
});

describe('POST/PUT /api/appointments — location', () => {
    it('roundtrip: create with trimmed location, read it back, clear it with null, keep it when absent', async () => {
        const created = await create({ location: '  12 rue des Lilas, Paris  ' });
        expect(created.status).toBe(200);
        const id = created.body.data.id as string;
        expect(created.body.data.location).toBe('12 rue des Lilas, Paris');

        const listed = await getAll();
        expect(listed.body.data.find((a: { id: string }) => a.id === id).location).toBe('12 rue des Lilas, Paris');

        // absent on PUT → unchanged
        const kept = await request(app).put(`/api/appointments/${id}`).set(bearer(parent.token)).send({ title: 'Dentiste 2' });
        expect(kept.status).toBe(200);
        expect(kept.body.data.location).toBe('12 rue des Lilas, Paris');

        // null → cleared
        const cleared = await request(app).put(`/api/appointments/${id}`).set(bearer(parent.token)).send({ location: null });
        expect(cleared.status).toBe(200);
        expect(cleared.body.data.location).toBeNull();

        // '' → cleared too
        const set = await request(app).put(`/api/appointments/${id}`).set(bearer(parent.token)).send({ location: '  Gare de Lyon ' });
        expect(set.body.data.location).toBe('Gare de Lyon');
        const cleared2 = await request(app).put(`/api/appointments/${id}`).set(bearer(parent.token)).send({ location: '   ' });
        expect(cleared2.body.data.location).toBeNull();
    });

    it('400 when longer than 500 chars, on POST and PUT', async () => {
        const tooLong = 'x'.repeat(MAX_LOCATION_LENGTH + 1);
        const created = await create({ location: tooLong });
        expect(created.status).toBe(400);
        expect(created.body.error).toMatch(/location must be at most/);

        const ok = await create({ location: 'Chez nous' });
        const id = ok.body.data.id as string;
        const updated = await request(app).put(`/api/appointments/${id}`).set(bearer(parent.token)).send({ location: tooLong });
        expect(updated.status).toBe(400);
        expect(updated.body.error).toMatch(/location must be at most/);
        // unchanged after the refused update
        const listed = await getAll();
        expect(listed.body.data.find((a: { id: string }) => a.id === id).location).toBe('Chez nous');
    });

    it('accents and spaces survive the roundtrip', async () => {
        const created = await create({ location: 'Hôpital Saint-Louis, 1 avenue Claude Vellefaux, Paris 10e' });
        expect(created.body.data.location).toBe('Hôpital Saint-Louis, 1 avenue Claude Vellefaux, Paris 10e');
    });
});
