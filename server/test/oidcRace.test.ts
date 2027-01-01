import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Deterministic reproductions of the concurrent first sign-in windows, driven
 * at the resolveIdentity level against the real database. A barrier inside the
 * transaction holds one sign-in right after its identity lookup came back
 * empty, lets the other sign-in commit in between, then releases it: no
 * timing, no load, the interleaving is forced.
 */

const barrier = vi.hoisted(() => ({
    armed: false,
    paused: false,
    onPause: null as (() => void) | null,
    releasePromise: null as Promise<void> | null,
}));

vi.mock('../src/db', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/db')>();
    const withTransaction: typeof actual.withTransaction = (fn) =>
        actual.withTransaction(async (tx) => {
            const query: typeof tx.query = async (text, params) => {
                const result = await tx.query(text, params);
                if (
                    barrier.armed &&
                    !barrier.paused &&
                    text.includes('FROM user_identities WHERE issuer') &&
                    result.rows.length === 0
                ) {
                    barrier.paused = true;
                    barrier.onPause?.();
                    await barrier.releasePromise;
                }
                return result;
            };
            return fn({ query, afterCommit: tx.afterCommit });
        });
    return { ...actual, withTransaction };
});

import pool, { query, runMigrations } from '../src/db';
import { resetAuthConfigForTests } from '../src/config/authConfig';
import { OidcClaims, resolveIdentity, ResolveOutcome } from '../src/lib/oidcResolve';

const claims = (sub: string, email = 'race@example.org'): OidcClaims => ({
    iss: 'https://idp.test',
    sub,
    email,
    emailVerified: true,
    name: 'Race Tester',
});

const countRows = async (table: 'users' | 'user_identities'): Promise<number> =>
    (await query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

/**
 * Runs two sign-ins with the forced interleaving: `pausedClaims` is held after
 * its empty identity lookup, `committingClaims` runs to commit in between, then
 * the paused one resumes (its email lookup now sees the committed account).
 */
const runInterruptedRace = async (
    pausedClaims: OidcClaims,
    committingClaims: OidcClaims,
): Promise<{ paused: ResolveOutcome; committing: ResolveOutcome }> => {
    let release!: () => void;
    barrier.releasePromise = new Promise<void>((resolve) => (release = resolve));
    let markPaused!: () => void;
    const paused = new Promise<void>((resolve) => (markPaused = resolve));
    barrier.onPause = markPaused;
    barrier.paused = false;
    barrier.armed = true;

    const pausedRun = resolveIdentity(pausedClaims, { linkUserId: null, inviteToken: null });
    await paused;
    const committing = await resolveIdentity(committingClaims, { linkUserId: null, inviteToken: null });
    release();
    const pausedOutcome = await pausedRun;
    barrier.armed = false;
    return { paused: pausedOutcome, committing };
};

beforeAll(async () => {
    process.env.OIDC_ISSUER_URL = 'https://idp.test';
    process.env.OIDC_CLIENT_ID = 'race-test';
    process.env.OIDC_CLIENT_SECRET = 'race-test';
    resetAuthConfigForTests();
    await runMigrations();
});

afterAll(async () => {
    await pool.end();
});

beforeEach(async () => {
    barrier.armed = false;
    barrier.paused = false;
    barrier.onPause = null;
    barrier.releasePromise = null;
    resetAuthConfigForTests();
    await query('TRUNCATE users, oidc_flows RESTART IDENTITY CASCADE');
});

describe('two first sign-ins of the SAME identity, interrupted between the lookups', () => {
    it('both sign in to the one account it created', async () => {
        const same = claims('same-sub');
        const { paused, committing } = await runInterruptedRace(same, same);

        expect(committing.kind).toBe('login');
        // The paused sign-in saw the account in its email lookup but not the
        // identity in its first lookup: it must still sign in, not be refused.
        expect(paused.kind).toBe('login');
        if (committing.kind === 'login' && paused.kind === 'login') {
            expect(paused.payload.user.id).toBe(committing.payload.user.id);
            expect(paused.created).toBe(false);
        }
        expect(await countRows('users')).toBe(1);
        expect(await countRows('user_identities')).toBe(1);
    });
});

describe('a DIFFERENT identity with the same email, at the same window or racing', () => {
    it('is still refused account_conflict when interrupted between the lookups, and never linked', async () => {
        const { paused, committing } = await runInterruptedRace(claims('loser-sub'), claims('winner-sub'));

        expect(committing.kind).toBe('login');
        expect(paused).toEqual({ kind: 'error', code: 'account_conflict' });
        expect(await countRows('users')).toBe(1);
        expect(await countRows('user_identities')).toBe(1);
        const linked = await query('SELECT subject FROM user_identities');
        expect(linked.rows.map((row) => row.subject)).toEqual(['winner-sub']);
    });

    it('lets exactly one of two racing identities create the account, the other is refused', async () => {
        const outcomes = await Promise.all([
            resolveIdentity(claims('sub-a'), { linkUserId: null, inviteToken: null }),
            resolveIdentity(claims('sub-b'), { linkUserId: null, inviteToken: null }),
        ]);

        const logins = outcomes.filter((outcome) => outcome.kind === 'login');
        const refusals = outcomes.filter((outcome) => outcome.kind === 'error');
        expect(logins.length).toBe(1);
        expect(refusals).toEqual([{ kind: 'error', code: 'account_conflict' }]);
        expect(await countRows('users')).toBe(1);
        expect(await countRows('user_identities')).toBe(1);
    });
});
