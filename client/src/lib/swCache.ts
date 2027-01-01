/**
 * Partitioned offline cache — client half of the contract.
 *
 * The service worker (src/sw.js) keeps one API cache partition per family
 * identity so that two accounts sharing a device never read each other's
 * offline data. This module is what the app uses to drive it:
 *
 *  - `cachePartitionKey(user)` computes the partition identity: the family
 *    owner id, or the account's own id when standalone — the same identity
 *    the server filters data by (`req.userId`). Two accounts of one family
 *    share a partition; two families never do. Joining or leaving a family
 *    changes it, which is why those events re-sync the worker.
 *  - `syncSwUser(user | null)` tells the worker which partition is active.
 *    AuthContext calls it on bootstrap / login / register / join / leave /
 *    SSO / logout / auth-expired. `null` signs the device out of the cache:
 *    every partition is purged. Nothing is sent while the initial session
 *    restore is still in flight, so an offline reload never purges the
 *    partition the cached user is about to reclaim.
 *  - `readCacheMarker` / `notifyApiResponse` / `notifyApiCacheStatus`
 *    surface the offline marker the worker stamps on cached responses as a
 *    `window` event (`openfamily:api-cache`) that a banner can listen to.
 *
 * The worker is bundled separately and cannot import this module, so the
 * protocol constants are mirrored in sw.js; swCache.sw.test.ts runs the real
 * sw.js against these very constants to keep both halves in sync.
 */

/** Shell cache generation. Bumped when the precache strategy changes. */
export const SHELL_CACHE_NAME = 'openfamily-v4';
/** API partition caches are named `<prefix><familyOwnerId>`. */
export const API_PARTITION_PREFIX = 'openfamily-api-v4-user-';
/** Small key/value cache holding the worker's current identity across restarts. */
export const API_META_CACHE_NAME = 'openfamily-api-v4-meta';
/** Previous, unpartitioned generation — purged on sight by the worker. */
export const LEGACY_CACHE_NAMES = ['openfamily-v3', 'openfamily-api-v3'] as const;

/** postMessage types understood by sw.js. */
export const SW_SET_USER_MESSAGE = 'openfamily:sw:set-user';
export const SW_CLEAR_USER_MESSAGE = 'openfamily:sw:clear-user';

/** Headers the worker stamps on answers it serves from a partition. */
export const CACHE_MARKER_HEADER = 'X-OpenFamily-Cache';
export const CACHE_DATE_HEADER = 'X-OpenFamily-Cached-At';
export const CACHE_MARKER_OFFLINE = 'offline';

/** window event carrying the cache status of the latest API answer. */
export const API_CACHE_STATUS_EVENT = 'openfamily:api-cache';

export interface ApiCacheStatus {
    /** True when the answer came from the offline partition (or never arrived). */
    offline: boolean;
    /** When the served copy was cached; null when the answer is live. */
    cachedAt: string | null;
    /** The API endpoint the status belongs to. */
    endpoint: string;
}

export interface SetUserMessage {
    type: typeof SW_SET_USER_MESSAGE;
    /** The signed-in account: cache entries are keyed per account. */
    userId: string;
    /** The family identity: names the partition. */
    familyOwnerId: string;
}

export interface ClearUserMessage {
    type: typeof SW_CLEAR_USER_MESSAGE;
}

/** The account shape AuthContext works with (mirrors its User interface). */
export interface CacheUser {
    id: string;
    family_owner_id?: string | null;
}

/**
 * The partition identity of an account: the family owner id, or the account's
 * own id when it stands alone. This is the identity the server queries data
 * by, so a member sees exactly the family data their account may read — and
 * leaving a family moves the account to a fresh, empty partition.
 */
export const cachePartitionKey = (user: CacheUser): string => user.family_owner_id ?? user.id;

export const buildSetUserMessage = (user: CacheUser): SetUserMessage => ({
    type: SW_SET_USER_MESSAGE,
    userId: user.id,
    familyOwnerId: cachePartitionKey(user),
});

export const buildClearUserMessage = (): ClearUserMessage => ({ type: SW_CLEAR_USER_MESSAGE });

/**
 * Tells the service worker which partition is active (`user`), or that the
 * device is signed out (`null` — the worker purges every partition). No-op
 * where no service worker exists (demo build, native shell, unsupported
 * browser). On the very first load no worker controls the page yet, so the
 * message goes through the ready registration instead of the controller.
 */
export const syncSwUser = (user: CacheUser | null): void => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const message = user ? buildSetUserMessage(user) : buildClearUserMessage();
    if (navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage(message);
    } else {
        void navigator.serviceWorker.ready.then((registration) => {
            registration.active?.postMessage(message);
        });
    }
};

/** Reads the offline marker headers of a fetch answer. */
export const readCacheMarker = (headers: Headers): { offline: boolean; cachedAt: string | null } => ({
    offline: headers.get(CACHE_MARKER_HEADER) === CACHE_MARKER_OFFLINE,
    cachedAt: headers.get(CACHE_DATE_HEADER),
});

/**
 * Emits an API cache status as a window event so a banner can show
 * « offline data, cached on <date> » without polling. Live answers emit
 * `offline: false` too, so the banner can hide itself when data is fresh
 * again. The status is also MEMOIZED: on an offline reload the first
 * answer (/api/auth/me) can fail before any banner has mounted and would
 * have missed the window event — a late mount reads it back through
 * getLastApiCacheStatus. No-op outside a browser.
 */
let lastApiCacheStatus: ApiCacheStatus | null = null;

/** Latest status passed to notifyApiCacheStatus, or null when none was emitted yet. */
export const getLastApiCacheStatus = (): ApiCacheStatus | null => lastApiCacheStatus;

/**
 * Forgets the memoized status. Called on account/partition change and when
 * the shell unmounts (logout): the cached copy belongs to the previous
 * partition and must not leak into the next account's banner.
 */
export const clearLastApiCacheStatus = (): void => {
    lastApiCacheStatus = null;
};

export const notifyApiCacheStatus = (status: ApiCacheStatus): void => {
    lastApiCacheStatus = status;
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    window.dispatchEvent(new CustomEvent<ApiCacheStatus>(API_CACHE_STATUS_EVENT, { detail: status }));
};

/** Reads the marker headers of a fetch answer and emits the window event. */
export const notifyApiResponse = (response: Response, endpoint: string): void => {
    notifyApiCacheStatus({ ...readCacheMarker(response.headers), endpoint });
};
