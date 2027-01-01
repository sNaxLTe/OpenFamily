import { QueryFn } from '../db';
import { normalizeEmail } from './normalize';

export interface PendingInvite {
    id: string;
    ownerId: string;
    role: 'parent' | 'enfant';
}

/**
 * Stable machine-readable codes for a rejected invitation. The client maps
 * them to translated messages; they must never be reworded or renamed.
 * - invite_unknown:     no invite exists under this token
 * - invite_expired:     the invite is still pending but past its expiry
 * - invite_consumed:    the invite is no longer pending (accepted, revoked…)
 * - invite_wrong_email: the invite is addressed to a different e-mail
 */
export type InviteFailureReason =
    | 'invite_unknown'
    | 'invite_expired'
    | 'invite_consumed'
    | 'invite_wrong_email';

export type InviteCheck =
    | { ok: true; invite: PendingInvite }
    | { ok: false; reason: InviteFailureReason };

export interface InviteRow {
    id: string;
    owner_id: string;
    invitee_email: string | null;
    role: string | null;
    status: string;
    /**
     * Computed in SQL as `expires_at > NOW()`: the comparison stays on the
     * database's clock and session zone, exactly like the historical WHERE
     * clause (expires_at is a naive TIMESTAMP, read back as a local string).
     */
    not_expired: boolean;
}

/**
 * Why an invite row cannot be used, without any e-mail context: null when the
 * row is usable (pending and unexpired). A consumed invite that is also past
 * its expiry reads as consumed — its status is the more informative fact.
 */
export const inviteUnusableReason = (
    row: Pick<InviteRow, 'status' | 'not_expired'> | undefined,
): Exclude<InviteFailureReason, 'invite_wrong_email'> | null => {
    if (!row) return 'invite_unknown';
    if (row.status !== 'pending') return 'invite_consumed';
    if (!row.not_expired) return 'invite_expired';
    return null;
};

/**
 * Validates an invitation for a new account with the given (normalized) email.
 * The invite decides the family and the role; nothing the client sends does.
 * The row is read without status/expiry filters so the failure can be named
 * precisely (unknown, expired, consumed) instead of a generic "invalid".
 */
export const checkInvite = async (db: QueryFn, token: string, email: string): Promise<InviteCheck> => {
    const result = await db(
        `SELECT id, owner_id, invitee_email, role, status,
                (expires_at > NOW()) AS not_expired
         FROM family_invites WHERE token = $1`,
        [token],
    );
    const row = result.rows[0] as InviteRow | undefined;

    const unusable = inviteUnusableReason(row);
    if (unusable) return { ok: false, reason: unusable };

    // An invite addressed to a specific email can only be used by that address.
    if (row!.invitee_email && normalizeEmail(row!.invitee_email) !== email) {
        return { ok: false, reason: 'invite_wrong_email' };
    }

    return { ok: true, invite: { id: row!.id, ownerId: row!.owner_id, role: row!.role === 'enfant' ? 'enfant' : 'parent' } };
};

/**
 * Attaches a freshly created account to the inviting family and marks the
 * invite used. The owner's row is locked first, so a concurrent ownership
 * transfer cannot leave the new member pointing at a former owner.
 * Returns false when the inviter is no longer a family owner or the invite was
 * used in the meantime; the caller then rolls back.
 */
export const acceptInviteForNewUser = async (db: QueryFn, invite: PendingInvite, userId: string): Promise<boolean> => {
    const owner = await db(
        'SELECT id FROM users WHERE id = $1 AND family_owner_id IS NULL FOR UPDATE',
        [invite.ownerId],
    );
    if (owner.rows.length === 0) return false;

    const claimed = await db(
        "UPDATE family_invites SET status = 'accepted' WHERE id = $1 AND status = 'pending' RETURNING id",
        [invite.id],
    );
    if (claimed.rows.length === 0) return false;

    await db('UPDATE users SET family_owner_id = $1 WHERE id = $2', [invite.ownerId, userId]);
    return true;
};
