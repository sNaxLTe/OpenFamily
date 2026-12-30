import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { syncMealie } from '../src/services/integrations/mealie';
import { syncTandoor } from '../src/services/integrations/tandoor';

vi.mock('../src/services/integrations/mealie', () => ({
    testMealieConnection: vi.fn(),
    syncMealie: vi.fn(),
}));
vi.mock('../src/services/integrations/tandoor', () => ({
    testTandoorConnection: vi.fn(),
    syncTandoor: vi.fn(),
    fetchTandoorMealPlan: vi.fn(),
}));
vi.mock('../src/utils/urlGuard', () => ({
    assertSafeIntegrationUrl: vi.fn().mockResolvedValue(undefined),
    UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

const syncMealieMock = vi.mocked(syncMealie);
const syncTandoorMock = vi.mocked(syncTandoor);

beforeAll(startSuite);
afterAll(stopSuite);

let parent: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    parent = await registerWithPassword('parent@example.org');
    syncMealieMock.mockReset().mockResolvedValue({ imported: 1, errors: 0 });
    syncTandoorMock.mockReset().mockResolvedValue({ imported: 1, errors: 0 });
});

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const sync = (id: string, token = parent.token) =>
    request(app).post(`/api/integrations/${id}/sync`).set(as(token)).send({});

const createIntegration = async (type: 'mealie' | 'tandoor'): Promise<string> => {
    const result = await query(
        `INSERT INTO integrations (family_id, type, display_name, base_url, encrypted_credentials, status)
         VALUES ($1, $2, $2, 'https://integrations.example.org', 'encrypted', 'connected')
         RETURNING id`,
        [parent.user.id, type],
    );
    return result.rows[0].id as string;
};

const makeChild = async (): Promise<{ token: string; user: { id: string } }> => {
    const child = await registerWithPassword('child@example.org');
    await query(
        "UPDATE users SET family_owner_id = $1, role = 'enfant' WHERE id = $2",
        [parent.user.id, child.user.id],
    );
    const login = await request(app)
        .post('/api/auth/login')
        .send({ email: 'child@example.org', password: 'correct-horse-1' });
    expect(login.status).toBe(200);
    return { token: login.body.data.token as string, user: child.user };
};

describe('W7 Mealie sync throttle', () => {
    it('runs once, skips a second call within six hours, then runs after seven hours', async () => {
        const id = await createIntegration('mealie');
        const first = await sync(id);
        expect(first.status).toBe(200);
        expect(first.body.data).toEqual({ imported: 1, errors: 0 });
        expect(syncMealieMock).toHaveBeenCalledTimes(1);

        const beforeSkip = await query(
            'SELECT status, last_synced_at, last_error, updated_at FROM integrations WHERE id = $1',
            [id],
        );
        const second = await sync(id);
        expect(second.status).toBe(200);
        expect(second.body.data).toEqual({ imported: 0, errors: 0, skipped: true, reason: 'throttled' });
        expect(syncMealieMock).toHaveBeenCalledTimes(1);
        const afterSkip = await query(
            'SELECT status, last_synced_at, last_error, updated_at FROM integrations WHERE id = $1',
            [id],
        );
        expect(afterSkip.rows).toEqual(beforeSkip.rows);

        await query("UPDATE integrations SET last_synced_at = NOW() - INTERVAL '7 hours' WHERE id = $1", [id]);
        const third = await sync(id);
        expect(third.status).toBe(200);
        expect(third.body.data).toEqual({ imported: 1, errors: 0 });
        expect(syncMealieMock).toHaveBeenCalledTimes(2);
    });

    it('throttles a failed attempt without inventing a success and releases the lock', async () => {
        const id = await createIntegration('mealie');
        syncMealieMock
            .mockRejectedValueOnce(new Error('upstream down'))
            .mockResolvedValueOnce({ imported: 2, errors: 0 });

        const first = await sync(id);
        expect(first.status).toBe(500);
        expect(syncMealieMock).toHaveBeenCalledTimes(1);
        const failed = await query(
            'SELECT status, last_synced_at, last_error, updated_at FROM integrations WHERE id = $1',
            [id],
        );
        expect(failed.rows[0].status).toBe('error');
        expect(failed.rows[0].last_synced_at).toBeNull();
        expect(failed.rows[0].last_error).toBe('upstream down');

        const second = await sync(id);
        expect(second.status).toBe(200);
        expect(second.body.data).toEqual({ imported: 0, errors: 0, skipped: true, reason: 'throttled' });
        expect(syncMealieMock).toHaveBeenCalledTimes(1);
        const afterSkip = await query(
            'SELECT status, last_synced_at, last_error, updated_at FROM integrations WHERE id = $1',
            [id],
        );
        expect(afterSkip.rows).toEqual(failed.rows);

        await query("UPDATE integrations SET updated_at = NOW() - INTERVAL '7 hours' WHERE id = $1", [id]);
        const third = await sync(id);
        expect(third.status).toBe(200);
        expect(third.body.data).toEqual({ imported: 2, errors: 0 });
        expect(syncMealieMock).toHaveBeenCalledTimes(2);
    });

    it('returns a silent no-op to a concurrent request while the first sync is running', async () => {
        const id = await createIntegration('mealie');
        let release!: () => void;
        syncMealieMock.mockImplementation(() => new Promise((resolve) => {
            release = () => resolve({ imported: 1, errors: 0 });
        }));

        const firstPromise = sync(id).then((response) => response);
        await vi.waitFor(() => expect(syncMealieMock).toHaveBeenCalledTimes(1));
        const second = await sync(id);
        expect(second.status).toBe(200);
        expect(second.body.data).toEqual({ imported: 0, errors: 0, skipped: true, reason: 'sync_in_progress' });
        expect(syncMealieMock).toHaveBeenCalledTimes(1);

        release();
        const first = await firstPromise;
        expect(first.status).toBe(200);
        expect(first.body.data).toEqual({ imported: 1, errors: 0 });
        expect(syncMealieMock).toHaveBeenCalledTimes(1);
    });

    it('does not throttle other integration types', async () => {
        const id = await createIntegration('tandoor');
        const first = await sync(id);
        const second = await sync(id);
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        expect(second.body.data).toEqual({ imported: 1, errors: 0 });
        expect(syncTandoorMock).toHaveBeenCalledTimes(2);
        expect(syncMealieMock).not.toHaveBeenCalled();
    });

    it('keeps parent permissions and family scoping', async () => {
        const id = await createIntegration('mealie');
        const child = await makeChild();
        const forbidden = await sync(id, child.token);
        expect(forbidden.status).toBe(403);
        expect(syncMealieMock).not.toHaveBeenCalled();

        const other = await registerWithPassword('other@example.org');
        const outside = await sync(id, other.token);
        expect(outside.status).toBe(404);
        const missing = await sync('00000000-0000-0000-0000-000000000000');
        expect(missing.status).toBe(404);
        expect(syncMealieMock).not.toHaveBeenCalled();
    });
});
