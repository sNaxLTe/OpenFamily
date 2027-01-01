import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { query } from '../db';
import logger from './logger';

const vapidPublicKey = process.env.VAPID_PUBLIC_KEY ?? '';
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY ?? '';
const vapidSubject = process.env.VAPID_SUBJECT ?? 'mailto:admin@openfamily.local';

if (vapidPublicKey && vapidPrivateKey) {
    webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
} else {
    logger.warn('push.vapid_not_configured', {
        hint: 'Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT in .env',
    });
}

export { vapidPublicKey };

export interface PushPayload {
    title: string;
    body: string;
    url?: string;
    tag?: string;
    /** Account and family stamped by the server; the worker refuses any mismatch. */
    userId?: string;
    familyOwnerId?: string;
}

export async function sendPushToUser(userId: string, payload: PushPayload): Promise<void> {
    try {
        const { rows } = await query(
            `SELECT ps.id, ps.endpoint, ps.keys, ps.user_id,
                    COALESCE(u.family_owner_id, u.id) AS family_owner_id
             FROM push_subscriptions ps
             JOIN users u ON u.id = ps.user_id
             WHERE ps.user_id = $1`,
            [userId]
        );
        const subs = rows as Array<{
            id: string;
            endpoint: string;
            keys: { auth: string; p256dh: string };
            user_id: string;
            family_owner_id: string;
        }>;

        await Promise.allSettled(
            subs.map(async (row) => {
                const outcome = await sendPushToSubscription(
                    {
                        id: row.id,
                        endpoint: row.endpoint,
                        keys: row.keys,
                        userId: row.user_id,
                        familyOwnerId: row.family_owner_id,
                    },
                    payload
                );
                if (outcome.ok) return;
                if (outcome.kind === 'gone') {
                    // Remove only this account's subscription row, never another
                    // account that happens to share the same endpoint string.
                    await query('DELETE FROM push_subscriptions WHERE id = $1 AND user_id = $2', [row.id, row.user_id]);
                    logger.info('push.subscription_removed', { endpoint: row.endpoint.slice(0, 40) });
                } else if (outcome.kind === 'error') {
                    logger.warn('push.send_failed', { error: outcome.error });
                }
            })
        );
    } catch (err) {
        // Legacy callers rely on a best-effort, never-throw contract.
        logger.warn('push.send_failed', { error: err instanceof Error ? err.message : String(err) });
    }
}

// ─── Detailed per-subscription send API (additive) ──────────────────────────
//
// sendPushToUser above stays the never-throw, best-effort entry point for all
// existing callers. The API below sends to ONE identified subscription and
// reports a structured outcome, so a caller that tracks deliveries (the budget
// reminder outbox, annual/0012) can retry only what actually failed.

export interface PushSubscriptionTarget {
    /** push_subscriptions.id — deliveries are tracked per subscription, not per endpoint string. */
    id: string;
    endpoint: string;
    keys: { auth: string; p256dh: string };
    /** Exact account that owns this subscription. */
    userId: string;
    /** Family identity at send time (owner id, or own id when standalone). */
    familyOwnerId: string;
}

export type PushSendOutcome =
    | { ok: true }
    | {
          ok: false;
          /** 'gone' = 410/404, the subscription is dead ; 'error' = retryable failure ;
           *  'unconfigured' = no VAPID keys, nothing was attempted. */
          kind: 'gone' | 'error' | 'unconfigured';
          statusCode?: number;
          error: string;
      };

export type PushSenderFn = (sub: PushSubscriptionTarget, payload: PushPayload) => Promise<PushSendOutcome>;

/** The real sender, backed by web-push. */
const webpushSender: PushSenderFn = async (sub, payload) => {
    if (!vapidPublicKey || !vapidPrivateKey) {
        return { ok: false, kind: 'unconfigured', error: 'push_not_configured' };
    }
    try {
        await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { auth: sub.keys.auth, p256dh: sub.keys.p256dh } },
            JSON.stringify(payload)
        );
        return { ok: true };
    } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number }).statusCode;
        const error = err instanceof Error ? err.message : String(err);
        if (statusCode === 410 || statusCode === 404) {
            return { ok: false, kind: 'gone', statusCode, error };
        }
        return { ok: false, kind: 'error', statusCode, error };
    }
};

let activeSender: PushSenderFn = webpushSender;

/**
 * Test seam, same pattern as provideOpenIdClientForTests: swap the sender to
 * inject per-endpoint successes/failures, and pass null to restore the real one.
 */
export const setPushSenderForTests = (sender: PushSenderFn | null): void => {
    activeSender = sender ?? webpushSender;
};

/** Sends to one subscription through the active sender and reports the outcome. Never throws. */
export const sendPushToSubscription = async (
    sub: PushSubscriptionTarget,
    payload: PushPayload
): Promise<PushSendOutcome> => {
    try {
        // Identity is authoritative: always derived from the subscription row,
        // never trusted from a caller-provided payload. Older/legacy payloads
        // without these fields are deliberately refused by the service worker.
        const identifiedPayload: PushPayload = {
            ...payload,
            userId: sub.userId,
            familyOwnerId: sub.familyOwnerId,
        };
        return await activeSender(sub, identifiedPayload);
    } catch (err) {
        return { ok: false, kind: 'error', error: err instanceof Error ? err.message : String(err) };
    }
};

// ─── Retry backoff for tracked deliveries ───────────────────────────────────

/** Base delay of the exponential backoff (first retry), in milliseconds. */
export const PUSH_BACKOFF_BASE_MS = 30_000;
/** The backoff never exceeds this cap, whatever the attempt count. */
export const PUSH_BACKOFF_MAX_MS = 3_600_000;
/** A tracked delivery is retried at most this many times, then stays 'failed'. */
export const PUSH_MAX_ATTEMPTS = 10;
/** How long a 'sending' claim (lease) is honored before it is considered abandoned. */
export const PUSH_LEASE_MS = 5 * 60_000;

/**
 * Exponential backoff with DETERMINISTIC jitter: the same (attempt, seed) always
 * gives the same delay, so tests can assert exact next_attempt_at values and two
 * workers never compute different schedules for the same row. Equal jitter: half
 * the capped delay, plus a pseudo-random second half derived from the seed — the
 * delay stays within [cap/2, cap) and never exceeds PUSH_BACKOFF_MAX_MS.
 *
 * @param attempt 1-based number of the attempt that just failed.
 * @param seed    stable per-row value (the outbox row id) decorrelating rows.
 */
export const pushBackoffDelayMs = (attempt: number, seed: string): number => {
    const capped = Math.min(PUSH_BACKOFF_MAX_MS, PUSH_BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
    const half = Math.floor(capped / 2);
    if (half === 0) return capped;
    const digest = createHash('sha256').update(`${seed}:${attempt}`).digest();
    return half + (digest.readUInt32BE(0) % half);
};
