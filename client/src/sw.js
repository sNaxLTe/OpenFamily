/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

const sw = /** @type {ServiceWorkerGlobalScope} */ (self);

// workbox-build (injectManifest) searches for the LITERAL string self.__WB_MANIFEST.
// Must reference self directly here; aliased access (sw.__WB_MANIFEST) is not detected.
// eslint-disable-next-line no-undef
const precacheManifest = self.__WB_MANIFEST;

// ── Cache generations ────────────────────────────────────────────────────────
// The shell is versioned: a new generation purges the previous one at
// activation (see 'activate'). API answers are kept in ONE PARTITION PER
// FAMILY IDENTITY ('openfamily-api-v4-user-<familyOwnerId>') so two accounts
// sharing a device never read each other's offline data. The client tells the
// worker which partition is active (messages below); the worker never guesses
// it from a request, because a request carries no trustworthy identity.
//
// These constants mirror client/src/lib/swCache.ts, which the worker cannot
// import (it is bundled separately). swCache.sw.test.ts runs this file against
// the client module's constants to keep both halves in sync.
const SHELL_CACHE = 'openfamily-v4';
const API_PARTITION_PREFIX = 'openfamily-api-v4-user-';
const META_CACHE = 'openfamily-api-v4-meta';
const OFFLINE_URL = '/index.html';

/**
 * Legacy caches purged at activation — EXPLICIT names only, mirror of
 * LEGACY_CACHE_NAMES in client/src/lib/swCache.ts (the worker is bundled
 * separately and cannot import it; the swCache.sw.test.ts protocol test
 * keeps both lists in sync). Versioned API partitions (openfamily-api-vN-user-*)
 * are NEVER deleted at activation, of any generation: an offline device must
 * keep its data across an app upgrade. When the shell generation bumps, add
 * the old shell name to this list.
 */
const LEGACY_CACHE_NAMES = ['openfamily-v3', 'openfamily-api-v3'];

// Message types posted by the client (client/src/lib/swCache.ts).
const SET_USER_MESSAGE = 'openfamily:sw:set-user';
const CLEAR_USER_MESSAGE = 'openfamily:sw:clear-user';

// Headers stamped on answers served from a partition, read by the client
// (lib/swCache.ts) to show an « offline data » banner.
const CACHE_MARKER_HEADER = 'X-OpenFamily-Cache';
const CACHE_DATE_HEADER = 'X-OpenFamily-Cached-At';
const CACHE_MARKER_OFFLINE = 'offline';

// Synthetic URL used only as a key/value entry holding the current identity,
// so a restarted worker finds its partition again before the app re-syncs.
const META_URL = new URL('/__openfamily-sw__/session', sw.location.origin).toString();
// Query parameter added to cache keys so two accounts of one family never
// share a cache entry (the partition is per family, the entries per account).
const ACCOUNT_KEY_PARAM = '__of_account';

/** @type {{ userId: string, familyOwnerId: string } | null} */
let currentUser = null;
/**
 * Bumped on every identity CHANGE (never on a same-identity re-sync). A
 * request captures it at start: if the account switches while the request is
 * in flight, the generation no longer matches and the answer is dropped
 * (explicit 503) instead of leaking across identities. The counter also
 * catches a A→B→A double switch, where the identity value alone would match
 * again.
 */
let sessionGeneration = 0;

/** Value comparison of two identities, null included. */
const sameIdentity = (a, b) => (a === null && b === null)
    || (a !== null && b !== null && a.userId === b.userId && a.familyOwnerId === b.familyOwnerId);

/**
 * Captures the active identity and its generation, plus a predicate telling
 * whether that identity is still the active one. Every identity change bumps
 * the generation, so a request still in flight when the account switches (or
 * logs out) knows its answer belongs to the previous session. Both network
 * paths use this same capture, so the guard cannot drift between them.
 */
const captureSession = () => {
    const identity = currentUser;
    const generation = sessionGeneration;
    return {
        identity,
        stillCurrent: () => sessionGeneration === generation && sameIdentity(currentUser, identity),
    };
};

const partitionName = (familyOwnerId) => API_PARTITION_PREFIX + familyOwnerId;

const isAppCache = (name) => name.startsWith('openfamily-');

/** Reads the persisted identity, if a previous worker stored one. */
const restoreSession = async () => {
    try {
        const cache = await caches.open(META_CACHE);
        const cached = await cache.match(META_URL);
        if (cached) {
            const session = await cached.json();
            if (session && typeof session.userId === 'string' && typeof session.familyOwnerId === 'string') {
                currentUser = { userId: session.userId, familyOwnerId: session.familyOwnerId };
            }
        }
    } catch {
        // No persisted identity (first run, cleared storage): start signed out.
    }
};

// Every handler awaits this before touching partitions, so a message that
// arrives during startup is applied after the restore, never overwritten by it.
const ready = restoreSession();

const persistSession = async () => {
    const cache = await caches.open(META_CACHE);
    if (currentUser) {
        await cache.put(META_URL, new Response(JSON.stringify(currentUser), {
            headers: { 'Content-Type': 'application/json' },
        }));
    } else {
        await cache.delete(META_URL);
    }
};

/**
 * Deletes app caches, keeping the shell, the meta cache and — when given —
 * one family partition. Used on account change (keep the new family) and on
 * logout (keep none). Foreign caches are left alone. Partitions are NEVER
 * purged at activation: an offline reload must find the cached user's data.
 */
const purgeAppCaches = async (keepFamilyOwnerId) => {
    const keys = await caches.keys();
    await Promise.all(keys.map((name) => {
        if (!isAppCache(name)) return undefined;
        if (name === SHELL_CACHE || name === META_CACHE) return undefined;
        if (keepFamilyOwnerId && name === partitionName(keepFamilyOwnerId)) return undefined;
        return caches.delete(name);
    }));
};

/**
 * Activation purge: ONLY the explicitly named legacy caches go away.
 * Versioned partitions are never deleted here — not even ones from another
 * generation (see LEGACY_CACHE_NAMES above).
 */
const purgeLegacyCaches = async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((name) => (
        LEGACY_CACHE_NAMES.includes(name) ? caches.delete(name) : undefined
    )));
};

/** Cache key of an API GET: the URL plus the account, so entries never mix. */
const cacheKey = (request, userId) => {
    const url = new URL(request.url);
    url.searchParams.set(ACCOUNT_KEY_PARAM, userId);
    return new Request(url.toString(), { method: 'GET' });
};

/** A storable copy of a network answer, stamped with its caching date. */
const stampCachedAt = (response) => {
    const headers = new Headers(response.headers);
    headers.set(CACHE_DATE_HEADER, new Date().toISOString());
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
};

/** A partition answer, marked as offline for the client. */
const markOffline = (cached) => {
    const headers = new Headers(cached.headers);
    headers.set(CACHE_MARKER_HEADER, CACHE_MARKER_OFFLINE);
    return new Response(cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers,
    });
};

/** The explicit answer for an API call that cannot reach the network. */
const offlineJson = () => new Response(
    JSON.stringify({ success: false, error: 'offline', offline: true }),
    {
        status: 503,
        headers: {
            'Content-Type': 'application/json',
            [CACHE_MARKER_HEADER]: CACHE_MARKER_OFFLINE,
        },
    }
);

/**
 * Network only, with an explicit 503 when the network fails. Used for
 * everything that must never be cached: /api/auth/** (any method) and API
 * writes. Writes are never queued either — offline, the caller gets a clean
 * 503 JSON answer instead of a generic network error.
 *
 * Same session guard as networkFirstApi: the identity is captured at start
 * (after the session restore), and if a switch or logout lands while the
 * call is in flight, the answer belongs to the previous session — it is
 * never handed to the new one, even though this path never caches. Explicit
 * 503, once, no retry. The offline 503 itself is generated here, so it is
 * safe in every session state — that is what lets an offline reload answer
 * /api/auth/me with 503 and then restore the cached user.
 *
 * Normal sign-in flows are unaffected: the identity message always follows
 * the response processing in the app, so no switch happens during the call.
 */
const networkOnly = async (request) => {
    await ready;
    const { stillCurrent } = captureSession();
    let response;
    try {
        response = await fetch(request);
    } catch {
        // No answer exists to leak: the 503 is generated here, safe in any state.
        return offlineJson();
    }
    return stillCurrent() ? response : offlineJson();
};

/**
 * Cache-Control is honored by THIS worker, not by the Cache API: the latter
 * does not refuse `no-store`. Directive names are case-insensitive and may
 * carry whitespace or an argument, so parse them instead of using a substring.
 */
const hasNoStore = (response) => (response.headers.get('Cache-Control') || '')
    .split(',')
    .some((part) => part.trim().split('=', 1)[0].trim().toLowerCase() === 'no-store');

/**
 * Network-first API read, cached in the active family partition. Offline, the
 * partition answers — marked with the caching date — and a miss answers the
 * explicit 503. Without an active identity nothing is read from or written to
 * any partition: a request carries no trustworthy account identity.
 *
 * Race guarantee: the identity is captured when the request STARTS, together
 * with the session generation. If the account switches while the network call
 * or the cache read/write is in flight, the answer belongs to the previous
 * identity — it is NEVER handed to the new session and NEVER written to any
 * partition. The caller gets the explicit 503, once, with no retry loop; the
 * page (now on the new account) issues its own requests, which capture the
 * new identity and work normally.
 */
const networkFirstApi = async (request) => {
    await ready;
    // Capture at start: everything this request reads or writes must belong
    // to this identity, even if a switch lands mid-flight.
    const { identity, stillCurrent } = captureSession();

    let response;
    try {
        response = await fetch(request);
    } catch {
        // Offline: only the captured identity's partition may answer, and
        // only while that identity is still the active one.
        if (!identity || !stillCurrent()) return offlineJson();
        const cache = await caches.open(partitionName(identity.familyOwnerId));
        const key = cacheKey(request, identity.userId);
        const cached = await cache.match(key);
        // A switch may have landed while reading (the partition may even have
        // been purged since): never serve the entry then.
        if (!stillCurrent()) return offlineJson();
        if (cached && hasNoStore(cached)) {
            // An older worker may have ignored Cache-Control. Fail closed and
            // remove that legacy entry instead of disclosing it offline.
            await cache.delete(key).catch(() => undefined);
            return offlineJson();
        }
        return cached ? markOffline(cached) : offlineJson();
    }

    // A switch during the network call invalidates the answer: it belongs to
    // the previous identity, so it must not reach the new session or a cache.
    if (!stillCurrent()) return offlineJson();
    if (response && identity) {
        try {
            const cache = await caches.open(partitionName(identity.familyOwnerId));
            if (stillCurrent()) {
                const key = cacheKey(request, identity.userId);
                if (hasNoStore(response)) {
                    // Also invalidate an older cacheable copy of this URL.
                    await cache.delete(key);
                } else if (response.ok) {
                    await cache.put(key, stampCachedAt(response.clone()));
                    // A switch landed while writing: undo it, so no entry of the
                    // previous identity survives in a partition opened after the purge.
                    if (!stillCurrent()) await cache.delete(key).catch(() => undefined);
                }
            }
        } catch {
            // Caching is best-effort; the network answer still goes out.
        }
    }
    return stillCurrent() ? response : offlineJson();
};

sw.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(SHELL_CACHE).then((cache) => {
            const urls = precacheManifest
                .filter((entry) => entry.url && !entry.url.startsWith('http'))
                .map((entry) => entry.url);
            // Always keep the app shell available for offline navigation.
            if (!urls.includes(OFFLINE_URL)) urls.push(OFFLINE_URL);
            // Individual puts, NOT cache.addAll: addAll is atomic, so a single
            // missing lazy chunk would prevent the WHOLE shell from being
            // cached. allSettled skips individual failures (missing assets,
            // offline install…) and keeps every URL that did load.
            return Promise.allSettled(urls.map(async (url) => {
                const response = await fetch(url);
                if (response.ok) await cache.put(url, response);
            }));
        }).then(() => sw.skipWaiting())
    );
});

sw.addEventListener('activate', (event) => {
    event.waitUntil(
        // Only the explicitly named legacy caches go away here. Partitions
        // stay — of ANY generation: the worker does not know who is signed in
        // yet, and an offline device must keep its data across an app upgrade
        // (the app re-syncs right after).
        purgeLegacyCaches().then(() => sw.clients.claim())
    );
});

/**
 * A push subscription belongs to a browser profile, not to an OpenFamily
 * account. Drop it on logout or when the ACCOUNT changes; a mere family change
 * for the same account keeps it (new sends carry the new family identity).
 * The server copy is removed best-effort by the app while its old token is
 * still valid; this local unsubscribe is the fail-closed fallback everywhere.
 */
const unsubscribeFromPush = async () => {
    try {
        const subscription = await sw.registration.pushManager.getSubscription();
        if (subscription) await subscription.unsubscribe();
    } catch {
        // Push may be unsupported or permission may have been revoked. The
        // identity check in the push handler still prevents any display.
    }
};

/** Already-visible notifications must not outlive their account/family. */
const closeStaleNotifications = async () => {
    try {
        if (typeof sw.registration.getNotifications !== 'function') return;
        const identity = currentUser;
        const notifications = await sw.registration.getNotifications();
        await Promise.all(notifications.map(async (notification) => {
            const data = notification.data;
            const matches = identity !== null
                && data && typeof data === 'object'
                && data.userId === identity.userId
                && data.familyOwnerId === identity.familyOwnerId;
            // Logout closes everything; a switch closes other accounts,
            // other families, and legacy notifications without identity.
            if (!matches) await notification.close();
        }));
    } catch {
        // Notification storage can be unavailable on some browsers. Future
        // pushes and clicks still fail closed on the active identity.
    }
};

// The client (AuthContext, via lib/swCache.ts) posts the active identity on
// bootstrap / login / register / join / leave / SSO, and a clear on logout /
// auth-expired. Nothing is purged until one of these messages arrives.
sw.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === SET_USER_MESSAGE
        && typeof data.userId === 'string'
        && typeof data.familyOwnerId === 'string') {
        event.waitUntil((async () => {
            await ready;
            const next = { userId: data.userId, familyOwnerId: data.familyOwnerId };
            const previous = currentUser;
            // A different identity invalidates every request still in flight
            // for the previous one (they answer 503 rather than leak across).
            // Re-syncing the SAME identity (each bootstrap) changes nothing.
            if (!sameIdentity(previous, next)) sessionGeneration += 1;
            // Set the new identity BEFORE awaiting anything: pushes for the
            // previous account fail closed immediately, even if unsubscribe
            // or cache purging is slow.
            currentUser = next;
            await persistSession();
            // Account change: every other partition (and any legacy cache)
            // goes away, so the new account never reads the previous one's
            // offline data. Re-syncing the same identity is a no-op.
            await purgeAppCaches(data.familyOwnerId);
            // Only a PROVEN account change unsubscribes here. previous=null can
            // mean that just the meta cache was evicted, not that the user logged
            // out; exact payload/click identity checks still fail closed. Actual
            // logout and orphan cleanup go through CLEAR_USER below.
            if (previous !== null && previous.userId !== next.userId) await unsubscribeFromPush();
            await closeStaleNotifications();
        })());
        return;
    }

    if (data.type === CLEAR_USER_MESSAGE) {
        event.waitUntil((async () => {
            await ready;
            if (currentUser !== null) sessionGeneration += 1;
            currentUser = null;
            await persistSession();
            // Logout / auth-expired: no partition may survive the session.
            await purgeAppCaches(null);
            // Also clean an orphaned browser subscription when the persisted
            // identity was already null (metadata lost on a shared device).
            await unsubscribeFromPush();
            await closeStaleNotifications();
        })());
    }
});

sw.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    // API calls on this origin. Cross-origin API hosts (a separately served
    // backend) are left to the network: the worker only partitions what it
    // can identify as this app's own API.
    if (url.origin === sw.location.origin && url.pathname.startsWith('/api/')) {
        // Sign-in, session and account endpoints: always live, never cached.
        if (url.pathname.startsWith('/api/auth/')) {
            event.respondWith(networkOnly(request));
            return;
        }
        // Writes: never cached, never queued; offline answers an explicit 503.
        if (request.method !== 'GET') {
            event.respondWith(networkOnly(request));
            return;
        }
        event.respondWith(networkFirstApi(request));
        return;
    }

    if (request.method !== 'GET') return;

    // App navigations: try the network first, fall back to the cached shell when offline.
    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request).catch(() =>
                caches.match(request).then((cached) => cached ?? caches.match(OFFLINE_URL))
            )
        );
        return;
    }

    // Static assets: cache-first (the shell cache holds the precached build).
    event.respondWith(
        caches.open(SHELL_CACHE).then((cache) => cache.match(request))
            .then((cached) => cached ?? fetch(request))
    );
});

// ── Push notifications ───────────────────────────────────────────────────────

/**
 * Local validation of a notification target URL — mirror of safeInternalUrl in
 * client/src/lib/notificationRoute.ts, which the worker cannot import (it is
 * bundled separately). Only an internal absolute path is accepted: a string
 * starting with '/' but not '//' (protocol-relative), with no backslash (URL
 * parsers treat backslashes as slashes for HTTP(S), so '/\\evil' must not
 * become a protocol-relative navigation) and no control character. Anything
 * else — external URL, scheme, protocol-relative, backslash trick — falls
 * back to '/'. Applied when the push payload is stored AND at click time.
 */
const safeNotificationUrl = (value) => {
    if (typeof value !== 'string') return '/';
    const trimmed = value.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/';
    if (trimmed.includes('\\') || /[\u0000-\u001F\u007F]/.test(trimmed)) return '/';
    return trimmed;
};

sw.addEventListener('push', (event) => {
    event.waitUntil((async () => {
        await ready;
        if (!event.data) return;

        let payload;
        try {
            payload = event.data.json();
        } catch {
            // Plain-text/legacy pushes carry no verifiable account identity.
            return;
        }
        // JSON `null`, arrays and scalars are not notification payloads. Most
        // importantly, never dereference them: fail closed without crashing.
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;

        const { identity, stillCurrent } = captureSession();
        if (!identity || !stillCurrent()) return;
        // Missing identity (legacy push), wrong account, or wrong family: do
        // not display anything on a shared/logged-out device.
        if (payload.userId !== identity.userId || payload.familyOwnerId !== identity.familyOwnerId) return;

        const title = typeof payload.title === 'string' && payload.title.length > 0
            ? payload.title
            : 'OpenFamily';
        const options = {
            body: typeof payload.body === 'string' ? payload.body : '',
            icon: '/icon-192.png',
            badge: '/icon-192.png',
            tag: typeof payload.tag === 'string' ? payload.tag : 'openfamily',
            data: {
                url: safeNotificationUrl(payload.url),
                userId: identity.userId,
                familyOwnerId: identity.familyOwnerId,
            },
            requireInteraction: false,
            vibrate: [200, 100, 200],
        };

        if (!stillCurrent()) return;
        await sw.registration.showNotification(title, options);
        // If logout/switch raced the display call, remove the notification
        // that may have appeared after the identity-change cleanup ran.
        if (!stillCurrent()) await closeStaleNotifications();
    })());
});

sw.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil((async () => {
        await ready;
        const data = event.notification.data;
        const { identity, stillCurrent } = captureSession();
        // A notification displayed before logout/account switch must not focus
        // or navigate whichever window happens to be first in the list.
        if (!identity || !stillCurrent() || !data || typeof data !== 'object') return;
        if (data.userId !== identity.userId || data.familyOwnerId !== identity.familyOwnerId) return;

        const url = safeNotificationUrl(data.url);
        const clientList = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (!stillCurrent()) return;
        for (const client of clientList) {
            if ('focus' in client && 'navigate' in client) {
                try {
                    await client.focus();
                    if (!stillCurrent()) return;
                    await client.navigate(url);
                    return;
                } catch {
                    // A closed/discarded window must not break the click; try
                    // the next one, then open a fresh window below.
                }
            }
        }
        if (stillCurrent()) await sw.clients.openWindow(url);
    })());
});
