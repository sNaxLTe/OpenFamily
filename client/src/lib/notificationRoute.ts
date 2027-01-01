/**
 * Where a tap on a notification leads.
 *
 * Since snax/0007-notifications-url a notification may carry its own in-app
 * path (e.g. '/calendar?edit=birthday-<memberId>-<year>'), persisted by the
 * server. That path wins, but only when it is a SAFE internal one: it must
 * start with '/' and not with '//', and contain no backslash or control
 * character — a normalized protocol-relative or absolute URL would leave the
 * app. Anything else falls back to the historical type-based route,
 * so older rows (url NULL) and older servers behave exactly as before.
 */

/** The smallest shape the decision needs (AppNotification satisfies it). */
export interface NotificationRouteTarget {
    type?: string | null;
    url?: string | null;
}

/** A safe internal path, or null when the URL must not be followed. */
export const safeInternalUrl = (url: string | null | undefined): string | null => {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
    // URL parsers treat backslashes as slashes for HTTP(S) URLs: '/\\evil'
    // must not become a protocol-relative navigation after normalization.
    // Control characters are never valid in an in-app route either.
    if (trimmed.includes('\\') || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
    return trimmed;
};

/**
 * The route a notification opens: its own safe internal URL when it has one,
 * otherwise the page its type implies.
 */
export function notificationRoute(n: NotificationRouteTarget): string {
    const own = safeInternalUrl(n.url);
    if (own) return own;

    const t = n.type || '';
    if (t.startsWith('family')) return '/family';
    if (t.startsWith('task')) return '/tasks';
    if (t.startsWith('appointment') || t.startsWith('reminder') || t.startsWith('calendar')) return '/calendar';
    if (t.startsWith('shopping')) return '/shopping';
    if (t.startsWith('meal')) return '/meal-planning';
    if (t.startsWith('recipe')) return '/recipes';
    if (t.startsWith('budget')) return '/budget';
    if (t.startsWith('schedule') || t.startsWith('planning')) return '/planning';
    return '/';
}
