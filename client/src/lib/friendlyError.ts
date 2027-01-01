import type { TFunction } from 'i18next';
import { ApiError } from './api';

/**
 * Maps a raw server error to a translated, user-facing message.
 *
 * Server validation errors are English technical strings — sometimes with a
 * column name, e.g. "paperless_document_id must be a positive integer or
 * null" — and must never be rendered verbatim to a French-speaking family.
 * Known messages map to dedicated i18n keys; anything else falls back to a
 * generic translated error.
 */
const KNOWN: Array<[RegExp, string]> = [
    [/^category, amount and date are required$/i, 'budget:errors.fieldsRequired'],
    [/^paperless_document_id must be/i, 'budget:errors.paperlessIdInvalid'],
    [/^Invalid reminder_(offset_days|time|overdue)$/i, 'tasks:errors.invalidReminder'],
    [/^Invalid (name|icon)$/i, 'lists:errors.invalidName'],
    [/^Invalid text$/i, 'lists:errors.invalidText'],
    [/^Invalid (category|from|to|name)$/i, 'lists:errors.invalidCategory'],
    [/^location must be at most \d+ characters$/i, 'calendar:errors.locationTooLong'],
];

export const friendlyApiError = (
    err: unknown,
    t: TFunction,
    fallbackKey = 'budget:errors.generic'
): string => {
    if (err instanceof ApiError || err instanceof Error) {
        const message = err.message ?? '';
        for (const [pattern, key] of KNOWN) {
            if (pattern.test(message)) return t(key);
        }
    }
    return t(fallbackKey);
};

/**
 * Stable invitation error codes returned by the server (lib/invites.ts) and
 * the auth:invite.errors.* key each one maps to. These codes are a contract:
 * never reword them server-side without updating this table.
 */
const INVITE_ERROR_KEYS: Record<string, string> = {
    invite_unknown: 'auth:invite.errors.unknown',
    invite_expired: 'auth:invite.errors.expired',
    invite_consumed: 'auth:invite.errors.consumed',
    invite_wrong_email: 'auth:invite.errors.wrongEmail',
};

/**
 * The translated message for a stable invitation error code, or null when the
 * error is not one (the caller then keeps its own fallback). Join and Login
 * share this so both pages tell the same story.
 */
export const inviteErrorMessage = (err: unknown, t: TFunction): string | null => {
    if (!(err instanceof ApiError || err instanceof Error)) return null;
    const key = INVITE_ERROR_KEYS[err.message ?? ''];
    return key ? t(key) : null;
};
