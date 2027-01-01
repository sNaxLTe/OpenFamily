import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, createInvite, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';

// Stable invitation error codes (lib/invites.ts): invite_unknown,
// invite_expired, invite_consumed, invite_wrong_email. The Join and Login
// pages map them to translated messages (client/src/lib/friendlyError.ts), so
// these strings are a contract: never reword them without updating the client.

beforeAll(startSuite);
afterAll(stopSuite);

let owner: { token: string; user: { id: string } };

beforeEach(async () => {
    await resetState();
    owner = await registerWithPassword('owner@example.org');
});

const registerWithInvite = (email: string, inviteToken: string) =>
    request(app).post('/api/auth/register')
        .send({ email, password: 'correct-horse-1', name: 'Invitee', inviteToken });

const expireInvite = (token: string) =>
    query("UPDATE family_invites SET expires_at = NOW() - interval '1 day' WHERE token = $1", [token]);

const setInviteStatus = (token: string, status: string) =>
    query('UPDATE family_invites SET status = $2 WHERE token = $1', [token, status]);

describe('register with an invitation: stable failure codes', () => {
    it('names an unknown token invite_unknown', async () => {
        const res = await registerWithInvite('new@example.org', 'a'.repeat(64));
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ success: false, error: 'invite_unknown' });
    });

    it('names an expired invite invite_expired', async () => {
        const token = await createInvite(owner.token);
        await expireInvite(token);
        const res = await registerWithInvite('new@example.org', token);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('invite_expired');
    });

    it('names an already-accepted invite invite_consumed', async () => {
        const token = await createInvite(owner.token);
        const first = await registerWithInvite('first@example.org', token);
        expect(first.status).toBe(200);

        const second = await registerWithInvite('second@example.org', token);
        expect(second.status).toBe(400);
        expect(second.body.error).toBe('invite_consumed');
    });

    it('names a revoked invite invite_consumed', async () => {
        const token = await createInvite(owner.token);
        await setInviteStatus(token, 'revoked');
        const res = await registerWithInvite('new@example.org', token);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('invite_consumed');
    });

    it('reads a consumed invite as consumed even when it is also past expiry', async () => {
        const token = await createInvite(owner.token);
        await setInviteStatus(token, 'accepted');
        await expireInvite(token);
        const res = await registerWithInvite('new@example.org', token);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('invite_consumed');
    });

    it('names an invite addressed to another e-mail invite_wrong_email (403)', async () => {
        const token = await createInvite(owner.token, 'someone@example.org');
        const res = await registerWithInvite('other@example.org', token);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('invite_wrong_email');

        // The address the invite was written for still gets in.
        const ok = await registerWithInvite('someone@example.org', token);
        expect(ok.status).toBe(200);
    });

    it('still accepts a valid invite and consumes it (control)', async () => {
        const token = await createInvite(owner.token);
        const res = await registerWithInvite('new@example.org', token);
        expect(res.status).toBe(200);
        const row = (await query('SELECT status FROM family_invites WHERE token = $1', [token])).rows[0] as { status: string };
        expect(row.status).toBe('accepted');
    });
});

describe('GET /api/invites/info/:token', () => {
    it('carries the same stable codes', async () => {
        const token = await createInvite(owner.token);
        const valid = await request(app).get(`/api/invites/info/${token}`);
        expect(valid.status).toBe(200);
        expect(valid.body.success).toBe(true);

        await expireInvite(token);
        const expired = await request(app).get(`/api/invites/info/${token}`);
        expect(expired.status).toBe(404);
        expect(expired.body.error).toBe('invite_expired');

        await setInviteStatus(token, 'revoked');
        const consumed = await request(app).get(`/api/invites/info/${token}`);
        expect(consumed.status).toBe(404);
        expect(consumed.body.error).toBe('invite_consumed');

        const unknown = await request(app).get(`/api/invites/info/${'b'.repeat(64)}`);
        expect(unknown.status).toBe(404);
        expect(unknown.body.error).toBe('invite_unknown');
    });
});

describe('POST /api/invites/join', () => {
    it('carries the same stable codes for a logged-in account', async () => {
        const member = await registerWithPassword('member@example.org');
        const join = (token: string) =>
            request(app).post('/api/invites/join')
                .set('Authorization', `Bearer ${member.token}`)
                .send({ token });

        const unknown = await join('c'.repeat(64));
        expect(unknown.status).toBe(404);
        expect(unknown.body.error).toBe('invite_unknown');

        const token = await createInvite(owner.token);
        await expireInvite(token);
        const expired = await join(token);
        expect(expired.status).toBe(404);
        expect(expired.body.error).toBe('invite_expired');

        await setInviteStatus(token, 'accepted');
        const consumed = await join(token);
        expect(consumed.status).toBe(404);
        expect(consumed.body.error).toBe('invite_consumed');
    });

    it('still joins a family on a valid invite (control)', async () => {
        const member = await registerWithPassword('member@example.org');
        const token = await createInvite(owner.token);
        const res = await request(app).post('/api/invites/join')
            .set('Authorization', `Bearer ${member.token}`)
            .send({ token });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });
});
