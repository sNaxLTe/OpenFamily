import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    app,
    createInvite,
    query,
    registerWithPassword,
    resetState,
    startSuite,
    stopSuite,
} from './helpers';
import { createNotification } from '../src/lib/notifications';

beforeAll(startSuite);
afterAll(stopSuite);

type Account = {
    token: string;
    user: { id: string; family_owner_id: string };
};

let owner: Account;
let member: Account;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const notificationRow = async (title: string) => {
    const result = await query('SELECT * FROM notifications WHERE title = $1', [title]);
    expect(result.rows).toHaveLength(1);
    return result.rows[0] as { id: string; user_id: string; is_read: boolean };
};

beforeEach(async () => {
    await resetState();
    owner = await registerWithPassword('owner@example.org') as Account;
    const invite = await createInvite(owner.token);
    const joined = await request(app).post('/api/auth/register').send({
        email: 'member@example.org',
        password: 'correct-horse-1',
        name: 'Member',
        inviteToken: invite,
    });
    expect(joined.status).toBe(200);
    member = joined.body.data as Account;
    expect(member.user.family_owner_id).toBe(owner.user.id);
    expect(member.user.id).not.toBe(owner.user.id);
});

describe('notifications are scoped to the authenticated account, not the family owner', () => {
    it('lists and counts only the member notifications and cannot mark the owner row read', async () => {
        await createNotification({ userId: owner.user.id, title: 'Owner private', message: 'Owner', type: 'test' });
        await createNotification({ userId: member.user.id, title: 'Member own', message: 'Member', type: 'test' });
        const ownerRow = await notificationRow('Owner private');
        const memberRow = await notificationRow('Member own');

        const listed = await request(app).get('/api/notifications').set(bearer(member.token));
        expect(listed.status).toBe(200);
        expect(listed.body.data.map((row: { title: string }) => row.title)).toEqual(['Member own']);
        const unread = await request(app).get('/api/notifications/unread-count').set(bearer(member.token));
        expect(unread.body.data).toEqual({ count: 1 });

        const foreignRead = await request(app)
            .put(`/api/notifications/${ownerRow.id}/read`)
            .set(bearer(member.token));
        expect(foreignRead.status).toBe(200);
        expect((await notificationRow('Owner private')).is_read).toBe(false);

        const ownRead = await request(app)
            .put(`/api/notifications/${memberRow.id}/read`)
            .set(bearer(member.token));
        expect(ownRead.status).toBe(200);
        expect((await notificationRow('Member own')).is_read).toBe(true);
        expect((await notificationRow('Owner private')).is_read).toBe(false);
    });

    it('read-all leaves the owner notifications untouched', async () => {
        await createNotification({ userId: owner.user.id, title: 'Owner unread', message: 'Owner', type: 'test' });
        await createNotification({ userId: member.user.id, title: 'Member unread', message: 'Member', type: 'test' });

        const response = await request(app).put('/api/notifications/read-all').set(bearer(member.token));
        expect(response.status).toBe(200);
        expect((await notificationRow('Member unread')).is_read).toBe(true);
        expect((await notificationRow('Owner unread')).is_read).toBe(false);

        const ownerUnread = await request(app).get('/api/notifications/unread-count').set(bearer(owner.token));
        const memberUnread = await request(app).get('/api/notifications/unread-count').set(bearer(member.token));
        expect(ownerUnread.body.data).toEqual({ count: 1 });
        expect(memberUnread.body.data).toEqual({ count: 0 });
    });
});

describe('push subscriptions are scoped to the authenticated account', () => {
    const endpoint = 'https://push.example.invalid/shared';
    const subscribe = (account: Account, auth: string) => request(app)
        .post('/api/notifications/subscribe')
        .set(bearer(account.token))
        .send({ endpoint, keys: { auth, p256dh: `${auth}-key` } });

    it('stores the same endpoint separately for owner and member, and deletes only the caller row', async () => {
        expect((await subscribe(member, 'member-auth')).status).toBe(200);
        expect((await subscribe(owner, 'owner-auth')).status).toBe(200);

        const stored = await query('SELECT user_id, keys FROM push_subscriptions WHERE endpoint = $1 ORDER BY user_id', [endpoint]);
        expect(stored.rows).toHaveLength(2);
        expect(stored.rows.map((row: { user_id: string }) => row.user_id).sort()).toEqual([
            member.user.id,
            owner.user.id,
        ].sort());

        const removed = await request(app)
            .delete('/api/notifications/subscribe')
            .query({ endpoint })
            .set(bearer(member.token));
        expect(removed.status).toBe(200);
        const remaining = await query('SELECT user_id FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
        expect(remaining.rows).toEqual([{ user_id: owner.user.id }]);
    });

    it('unsubscribe-all never deletes the owner subscriptions', async () => {
        await subscribe(member, 'member-auth');
        await subscribe(owner, 'owner-auth');
        await request(app)
            .post('/api/notifications/subscribe')
            .set(bearer(member.token))
            .send({ endpoint: 'https://push.example.invalid/member-2', keys: { auth: 'member-2', p256dh: 'member-2-key' } });

        const response = await request(app).delete('/api/notifications/subscribe').set(bearer(member.token));
        expect(response.status).toBe(200);
        const remaining = await query('SELECT user_id FROM push_subscriptions');
        expect(remaining.rows).toEqual([{ user_id: owner.user.id }]);
    });
});
