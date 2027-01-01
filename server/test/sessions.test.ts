import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTransaction } from '../src/db';
import { clients } from '../src/lib/broadcaster';
import { revokeUserSessions } from '../src/lib/authTokens';
import { app, createInvite, me, query, registerWithPassword, resetState, sso, startSuite, stopSuite } from './helpers';

beforeAll(startSuite);
afterAll(stopSuite);
beforeEach(() => resetState());

const status = async (token: string) => (await me(token)).status;
const login = async (email: string, password = 'correct-horse-1') =>
    (await request(app).post('/api/auth/login').send({ email, password })).body.data.token as string;

/** An owner and a member of the owner's family. */
const family = async () => {
    const owner = await registerWithPassword('owner@example.org');
    const invite = await createInvite(owner.token);
    const joined = await request(app).post('/api/auth/register')
        .send({ email: 'member@example.org', password: 'correct-horse-1', name: 'Member', inviteToken: invite });
    return { owner, member: joined.body.data as { token: string; user: { id: string; family_owner_id?: string; role?: string } } };
};

describe('family identity in auth payloads', () => {
    it('returns the stable owner id on sign-up and /me', async () => {
        const { owner, member } = await family();
        expect(owner.user.family_owner_id).toBe(owner.user.id);
        expect(member.user.family_owner_id).toBe(owner.user.id);
        const memberMe = await me(member.token);
        expect(memberMe.status).toBe(200);
        expect(memberMe.body.data.user.family_owner_id).toBe(owner.user.id);
    });

    it('returns the new family id and the actual role when an existing account joins', async () => {
        const owner = await registerWithPassword('owner@example.org');
        const standalone = await registerWithPassword('standalone@example.org');
        const invite = await createInvite(owner.token);
        const joined = await request(app)
            .post('/api/invites/join')
            .set('Authorization', `Bearer ${standalone.token}`)
            .send({ token: invite });
        expect(joined.status).toBe(200);
        expect(joined.body.data.user.family_owner_id).toBe(owner.user.id);
        expect(joined.body.data.user.role).toBe('parent');
    });
});

describe('token versions', () => {
    it('accepts tokens issued before versions existed, until the first revocation', async () => {
        const bob = await registerWithPassword('bob@example.org');
        const legacy = jwt.sign({ userId: bob.user.id, ownerId: bob.user.id }, process.env.JWT_SECRET!, { expiresIn: '1h' });
        expect(await status(legacy)).toBe(200);
        await request(app).post('/api/auth/logout-all').set('Authorization', `Bearer ${bob.token}`);
        expect(await status(legacy)).toBe(401);
    });

    it('refuses the token of a deleted account', async () => {
        const bob = await registerWithPassword('bob@example.org');
        await query('DELETE FROM users WHERE id = $1', [bob.user.id]);
        expect(await status(bob.token)).toBe(401);
    });

    it('is not touched by signing in again', async () => {
        const bob = await registerWithPassword('bob@example.org');
        await login('bob@example.org');
        expect(await status(bob.token)).toBe(200);
    });
});

describe('events that sign an account out everywhere', () => {
    it('sign out everywhere, this session included', async () => {
        const bob = await registerWithPassword('bob@example.org');
        const other = await login('bob@example.org');
        const response = await request(app).post('/api/auth/logout-all').set('Authorization', `Bearer ${bob.token}`);
        expect(response.status).toBe(200);
        expect(await status(bob.token)).toBe(401);
        expect(await status(other)).toBe(401);
    });

    it('a completed password reset', async () => {
        const bob = await registerWithPassword('bob@example.org');
        const resetToken = crypto.randomBytes(32).toString('hex');
        await query(
            "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + interval '1 hour')",
            [bob.user.id, crypto.createHash('sha256').update(resetToken).digest('hex')],
        );
        const reset = await request(app).post('/api/auth/password/reset').send({ token: resetToken, password: 'a-new-password-1' });
        expect(reset.status).toBe(200);
        expect(await status(bob.token)).toBe(401);
        expect(await status(await login('bob@example.org', 'a-new-password-1'))).toBe(200);
    });

    it('unlinking SSO: other sessions end, this one gets a fresh token', async () => {
        const bob = await registerWithPassword('bob@example.org');
        await sso({ link: true, token: bob.token });
        const other = await login('bob@example.org');
        const unlink = await request(app).delete('/api/auth/oidc/link').set('Authorization', `Bearer ${bob.token}`);
        expect(unlink.status).toBe(200);
        expect(await status(other)).toBe(401);
        expect(await status(unlink.body.data.token)).toBe(200);
        expect((await me(unlink.body.data.token)).body.data.user.sso_linked).toBe(false);
    });

    it('unlinking is refused when it would leave no way in', async () => {
        const alice = await sso();
        const unlink = await request(app).delete('/api/auth/oidc/link').set('Authorization', `Bearer ${alice.body.data.token}`);
        expect(unlink.status).toBe(409);
        expect(unlink.body.error).toBe('no_other_sign_in');
        expect(await status(alice.body.data.token)).toBe(200);
    });

    it('removal from the family: the member\'s tokens stop reaching the family', async () => {
        const { owner, member } = await family();
        const removed = await request(app).delete(`/api/invites/members/${member.user.id}`).set('Authorization', `Bearer ${owner.token}`);
        expect(removed.status).toBe(200);
        expect(await status(member.token)).toBe(401);
        expect(await status(owner.token)).toBe(200);
    });

    it('leaving the family: other devices end, this one continues on its own', async () => {
        const { owner, member } = await family();
        const otherDevice = await login('member@example.org');
        const left = await request(app).delete('/api/invites/leave').set('Authorization', `Bearer ${member.token}`);
        expect(left.status).toBe(200);
        expect(left.body.data.user.family_owner_id).toBe(member.user.id);
        expect(left.body.data.user.role).toBe('parent');
        expect(await status(otherDevice)).toBe(401);
        const fresh = await me(left.body.data.token);
        expect(fresh.status).toBe(200);
        expect(fresh.body.data.user.is_owner).toBe(true);
        expect(fresh.body.data.user.family_owner_id).toBe(member.user.id);
        expect(await status(owner.token)).toBe(200);
    });

    it('ownership transfer: everyone is signed out, the caller continues with the returned token', async () => {
        const { owner, member } = await family();
        const transfer = await request(app).post('/api/invites/transfer-ownership')
            .set('Authorization', `Bearer ${owner.token}`)
            .send({ newOwnerId: member.user.id });
        expect(transfer.status).toBe(200);
        expect(transfer.body.data.user.family_owner_id).toBe(member.user.id);
        expect(await status(owner.token)).toBe(401);
        expect(await status(member.token)).toBe(401);
        const fresh = await me(transfer.body.data.token);
        expect(fresh.status).toBe(200);
        expect(fresh.body.data.user.is_owner).toBe(false);
        expect(fresh.body.data.user.family_owner_id).toBe(member.user.id);
    });

    it('a role change does not sign anyone out', async () => {
        const { owner, member } = await family();
        const changed = await request(app).put(`/api/invites/members/${member.user.id}/role`)
            .set('Authorization', `Bearer ${owner.token}`).send({ role: 'enfant' });
        expect(changed.status).toBe(200);
        expect(await status(member.token)).toBe(200);
    });
});

describe('revokeUserSessions', () => {
    it('closes the account\'s live connections once the change commits', async () => {
        const bob = await registerWithPassword('bob@example.org');
        const socket = { close: vi.fn() };
        clients.set(bob.user.id, new Set([socket as never]));
        await withTransaction((tx) => revokeUserSessions(tx, [bob.user.id], 'test'));
        expect(socket.close).toHaveBeenCalledWith(4001, 'Session revoked');
        clients.delete(bob.user.id);
    });

    it('changes nothing when the surrounding change rolls back', async () => {
        const bob = await registerWithPassword('bob@example.org');
        const socket = { close: vi.fn() };
        clients.set(bob.user.id, new Set([socket as never]));
        await expect(withTransaction(async (tx) => {
            await revokeUserSessions(tx, [bob.user.id], 'test');
            throw new Error('boom');
        })).rejects.toThrow('boom');
        expect(socket.close).not.toHaveBeenCalled();
        expect(await status(bob.token)).toBe(200);
        clients.delete(bob.user.id);
    });
});

describe('owner identity is derived from the database, not from token claims', () => {
    // Defense in depth, not a fix for an open flaw: every family mutation
    // already revokes the account's sessions (see the describes above). These
    // tests pin the verification rule itself — verifyAccessToken reads
    // family_owner_id from the users row, so even a correctly signed token
    // whose ownerId claim is stale or forged reads the family the database
    // says, never the one the claim says.

    /** Signs a token with the account's CURRENT version but chosen claims. */
    const signWithClaims = async (userId: string, claims: Record<string, unknown>): Promise<string> => {
        const result = await query('SELECT token_version FROM users WHERE id = $1', [userId]);
        const row = result.rows[0] as { token_version: number };
        return jwt.sign({ userId, tv: row.token_version, ...claims }, process.env.JWT_SECRET!, { expiresIn: '1h' });
    };

    const addFamilyTask = async (ownerToken: string, title: string) => {
        const created = await request(app).post('/api/tasks')
            .set('Authorization', `Bearer ${ownerToken}`)
            .send({ title, due_date: '2026-12-01' });
        expect(created.status).toBe(200);
    };

    const taskTitles = async (token: string): Promise<string[]> => {
        const response = await request(app).get('/api/tasks').set('Authorization', `Bearer ${token}`);
        expect(response.status).toBe(200);
        return (response.body.data as Array<{ title: string }>).map((task) => task.title);
    };

    it('serves the database family even when the ownerId claim names the account itself', async () => {
        const { owner, member } = await family();
        await addFamilyTask(owner.token, 'Family task');

        // The claim says « standalone member »; the database says « member of
        // the owner's family ». The database wins.
        const forged = await signWithClaims(member.user.id, { ownerId: member.user.id });
        expect(await taskTitles(forged)).toContain('Family task');
    });

    it('a stale ownerId claim does not reach the family the account left', async () => {
        const { owner, member } = await family();
        await addFamilyTask(owner.token, 'Family task');

        const left = await request(app).delete('/api/invites/leave').set('Authorization', `Bearer ${member.token}`);
        expect(left.status).toBe(200);

        // A freshly signed token (current version) whose ownerId claim still
        // names the old family: the row is standalone now, so the old family's
        // data is out of reach whatever the claim says.
        const stale = await signWithClaims(member.user.id, { ownerId: owner.user.id });
        expect(await taskTitles(stale)).not.toContain('Family task');
    });

    it('a forged ownerId claim does not reach another family either', async () => {
        const { owner, member } = await family();
        const stranger = await registerWithPassword('stranger@example.org');
        await addFamilyTask(stranger.token, 'Stranger task');

        // The claim points at the stranger's family; the database row says the
        // member belongs to the owner's family (which has no tasks here).
        const forged = await signWithClaims(member.user.id, { ownerId: stranger.user.id });
        const titles = await taskTitles(forged);
        expect(titles).not.toContain('Stranger task');
    });
});
