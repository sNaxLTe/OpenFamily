import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
    API_META_CACHE_NAME,
    API_PARTITION_PREFIX,
    CACHE_DATE_HEADER,
    CACHE_MARKER_HEADER,
    CACHE_MARKER_OFFLINE,
    LEGACY_CACHE_NAMES,
    SHELL_CACHE_NAME,
    SW_CLEAR_USER_MESSAGE,
    SW_SET_USER_MESSAGE,
} from './swCache';

/**
 * Behavioural tests of the REAL service worker (src/sw.js), executed in a
 * node:vm sandbox against an in-memory CacheStorage and a programmable
 * fetch. The worker is bundled separately from the client modules, so these
 * tests are what keeps its protocol constants in sync with lib/swCache.ts
 * (see the last describe) and proves the privacy properties of the
 * partitioned offline cache:
 *
 *  - account A then account B: B never reads A's cached data;
 *  - logout purges every partition;
 *  - /api/auth/** is never cached;
 *  - offline navigation falls back to the precached shell;
 *  - static assets are cache-first;
 *  - offline API writes answer an explicit 503 JSON and are never queued;
 *  - activation purges legacy generations but never the partitions (an
 *    offline reload must find the cached user's data).
 */

const ORIGIN = 'https://app.test';
const SW_SOURCE = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

// ── In-memory Cache API ────────────────────────────────────────────────────

const keyOf = (input: unknown): string => {
    if (typeof input === 'string') return new URL(input, ORIGIN).toString();
    return (input as { url: string }).url;
};

type FetchFn = (input: { url: string; method: string; headers?: Record<string, string> }) => Promise<Response>;

/** A promise whose resolution the test controls (deferred fetch, gates). */
interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
}

const deferred = <T,>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

class MockCache {
    readonly store = new Map<string, Response>();
    /** Test hooks: called at match/put entry, and awaited before serving/storing. */
    matchHook: (() => void) | null = null;
    matchGate: Promise<void> | null = null;
    putHook: (() => void) | null = null;
    putGate: Promise<void> | null = null;

    constructor(private readonly fetchImpl: (url: string) => Promise<Response>) {}

    async match(input: unknown): Promise<Response | undefined> {
        this.matchHook?.();
        if (this.matchGate) await this.matchGate;
        return this.store.get(keyOf(input))?.clone();
    }

    async put(input: unknown, response: Response): Promise<void> {
        this.putHook?.();
        if (this.putGate) await this.putGate;
        this.store.set(keyOf(input), response);
    }

    async delete(input: unknown): Promise<boolean> {
        return this.store.delete(keyOf(input));
    }

    async addAll(urls: string[]): Promise<void> {
        // Emulates the REAL atomic behavior: any failure (network error or
        // non-ok response) rejects and NOTHING is stored. Kept so the red
        // proof can run the old addAll-based install against this mock.
        const responses = await Promise.all(urls.map((url) => this.fetchImpl(url)));
        responses.forEach((response, index) => {
            if (!response.ok) throw new Error(`addAll: ${urls[index]} responded ${response.status}`);
        });
        responses.forEach((response, index) => {
            this.store.set(keyOf(urls[index]), response);
        });
    }
}

class MockCacheStorage {
    readonly caches = new Map<string, MockCache>();

    constructor(private readonly fetchImpl: (url: string) => Promise<Response>) {}

    async open(name: string): Promise<MockCache> {
        let cache = this.caches.get(name);
        if (!cache) {
            cache = new MockCache(this.fetchImpl);
            this.caches.set(name, cache);
        }
        return cache;
    }

    async has(name: string): Promise<boolean> {
        return this.caches.has(name);
    }

    async delete(name: string): Promise<boolean> {
        return this.caches.delete(name);
    }

    async keys(): Promise<string[]> {
        return [...this.caches.keys()];
    }

    async match(input: unknown): Promise<Response | undefined> {
        for (const cache of this.caches.values()) {
            const hit = await cache.match(input);
            if (hit) return hit;
        }
        return undefined;
    }
}

// ── Worker harness ─────────────────────────────────────────────────────────

interface FetchSpec {
    url: string;
    method?: string;
    mode?: string;
    headers?: Record<string, string>;
}

interface DisplayedNotification {
    data: unknown;
    close: ReturnType<typeof vi.fn>;
}

interface World {
    caches: MockCacheStorage;
    fetchMock: ReturnType<typeof vi.fn>;
    skipWaiting: ReturnType<typeof vi.fn>;
    clients: {
        claim: ReturnType<typeof vi.fn>;
        matchAll: ReturnType<typeof vi.fn>;
        openWindow: ReturnType<typeof vi.fn>;
    };
    showNotification: ReturnType<typeof vi.fn>;
    pushUnsubscribe: ReturnType<typeof vi.fn>;
    setPushSubscription: (present: boolean) => void;
    setDisplayedNotifications: (notifications: DisplayedNotification[]) => void;
    /** Dispatches a push event with a JSON payload or a parser failure. */
    push: (payload: unknown, options?: { jsonThrows?: boolean }) => Promise<void>;
    /** Dispatches a notificationclick event with the given notification data. */
    click: (data: unknown) => Promise<{ close: ReturnType<typeof vi.fn> }>;
    postMessage: (data: unknown) => Promise<void>;
    request: (spec: FetchSpec) => Promise<Response | undefined>;
    /** Starts a request WITHOUT awaiting it, to switch accounts mid-flight. */
    startRequest: (spec: FetchSpec) => { settled: Promise<Response | undefined> };
    install: () => Promise<void>;
    activate: () => Promise<void>;
    partitionNames: () => Promise<string[]>;
}

interface WorldOptions {
    precache?: string[];
    fetchImpl?: FetchFn;
    /** Reuse another world's caches to simulate a worker restart. */
    caches?: MockCacheStorage;
    /** Simulate an existing browser-wide push subscription. */
    pushSubscription?: boolean;
}

const createWorld = (options: WorldOptions = {}): World => {
    const handlers = new Map<string, (event: never) => void>();
    const fetchMock = vi.fn(async (input: unknown): Promise<Response> => {
        const url = typeof input === 'string' ? new URL(input, ORIGIN).toString() : (input as { url: string }).url;
        const method = typeof input === 'string' ? 'GET' : ((input as { method?: string }).method ?? 'GET');
        const headers = typeof input === 'string' ? undefined : (input as { headers?: Record<string, string> }).headers;
        if (!options.fetchImpl) throw new TypeError('fetch failed (offline)');
        return options.fetchImpl({ url, method, headers });
    });
    const caches = options.caches ?? new MockCacheStorage((url) => fetchMock(url));
    let pushSubscriptionPresent = options.pushSubscription ?? false;
    const pushUnsubscribe = vi.fn(async () => {
        pushSubscriptionPresent = false;
        return true;
    });
    const getPushSubscription = vi.fn(async () => (pushSubscriptionPresent
        ? { endpoint: 'https://push.test/subscription', unsubscribe: pushUnsubscribe }
        : null));
    let displayedNotifications: DisplayedNotification[] = [];
    const getNotifications = vi.fn(async () => displayedNotifications);
    const self = {
        __WB_MANIFEST: (options.precache ?? []).map((url) => ({ url, revision: null })),
        location: { origin: ORIGIN },
        addEventListener: (type: string, handler: (event: never) => void) => {
            handlers.set(type, handler);
        },
        skipWaiting: vi.fn(() => Promise.resolve()),
        clients: {
            claim: vi.fn(() => Promise.resolve()),
            matchAll: vi.fn(() => Promise.resolve([])),
            openWindow: vi.fn(() => Promise.resolve(null)),
        },
        registration: {
            showNotification: vi.fn((_title: string, options: { data: unknown }) => {
                displayedNotifications.push({ data: options.data, close: vi.fn() });
                return Promise.resolve();
            }),
            getNotifications,
            pushManager: { getSubscription: getPushSubscription },
        },
    };
    const sandbox = {
        self,
        caches,
        fetch: fetchMock,
        Response,
        Request,
        Headers,
        URL,
        URLSearchParams,
        console,
    };
    vm.createContext(sandbox);
    vm.runInContext(SW_SOURCE, sandbox, { filename: 'sw.js' });

    const waitings: Promise<unknown>[] = [];
    const collect = (p: Promise<unknown>) => {
        waitings.push(p);
    };
    const flush = async () => {
        await Promise.all(waitings.splice(0));
    };

    const postMessage = async (data: unknown) => {
        handlers.get('message')?.({ data, waitUntil: collect } as never);
        await flush();
    };

    const startRequest = (spec: FetchSpec): { settled: Promise<Response | undefined> } => {
        // Plain object on purpose: undici refuses mode 'navigate', and the
        // worker only reads url/method/mode off the request it receives.
        const req = {
            url: spec.url,
            method: spec.method ?? 'GET',
            mode: spec.mode ?? 'same-origin',
            headers: spec.headers,
        };
        let responsePromise: Promise<Response> | undefined;
        handlers.get('fetch')?.({
            request: req,
            respondWith: (p: Promise<Response>) => {
                responsePromise = p;
            },
            waitUntil: collect,
        } as never);
        return {
            settled: (async () => {
                const response = responsePromise ? await responsePromise : undefined;
                await flush();
                return response;
            })(),
        };
    };

    const request = async (spec: FetchSpec): Promise<Response | undefined> => startRequest(spec).settled;

    const lifecycle = async (type: 'install' | 'activate') => {
        handlers.get(type)?.({ waitUntil: collect } as never);
        await flush();
    };

    const push = async (payload: unknown, options: { jsonThrows?: boolean } = {}) => {
        handlers.get('push')?.({
            data: {
                json: () => {
                    if (options.jsonThrows) throw new SyntaxError('invalid JSON');
                    return payload;
                },
                text: () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
            },
            waitUntil: collect,
        } as never);
        await flush();
    };

    const click = async (data: unknown) => {
        const close = vi.fn();
        handlers.get('notificationclick')?.({
            notification: { close, data },
            waitUntil: collect,
        } as never);
        await flush();
        return { close };
    };

    return {
        caches,
        fetchMock,
        skipWaiting: self.skipWaiting,
        clients: self.clients,
        showNotification: self.registration.showNotification,
        pushUnsubscribe,
        setPushSubscription: (present: boolean) => { pushSubscriptionPresent = present; },
        setDisplayedNotifications: (notifications: DisplayedNotification[]) => {
            displayedNotifications = notifications;
        },
        push,
        click,
        postMessage,
        request,
        startRequest,
        install: () => lifecycle('install'),
        activate: () => lifecycle('activate'),
        partitionNames: async () => (await caches.keys()).filter((k) => k.startsWith(API_PARTITION_PREFIX)),
    };
};

// ── Helpers ────────────────────────────────────────────────────────────────

const jsonResponse = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });

const setUser = (world: World, userId: string, familyOwnerId: string) =>
    world.postMessage({ type: SW_SET_USER_MESSAGE, userId, familyOwnerId });

const clearUser = (world: World) => world.postMessage({ type: SW_CLEAR_USER_MESSAGE });

const partitionOf = (familyOwnerId: string) => `${API_PARTITION_PREFIX}${familyOwnerId}`;

/** Same account-scoped cache key as the worker, for legacy-entry fixtures. */
const accountCacheKey = (url: string, userId: string): string => {
    const parsed = new URL(url);
    parsed.searchParams.set('__of_account', userId);
    return parsed.toString();
};

/** Bodies of every entry stored in a cache (empty when the cache doesn't exist). */
const cacheBodies = async (world: World, name: string): Promise<string[]> => {
    if (!(await world.caches.has(name))) return [];
    const cache = await world.caches.open(name);
    const bodies: string[] = [];
    for (const response of cache.store.values()) {
        bodies.push(await response.clone().text());
    }
    return bodies;
};

/**
 * Starts a request and waits until the worker has reached the network call —
 * which means the request's identity was already captured at start.
 */
const flyRequest = async (world: World, spec: FetchSpec, callCount = 1) => {
    const handle = world.startRequest(spec);
    await vi.waitFor(() => expect(world.fetchMock).toHaveBeenCalledTimes(callCount));
    return handle;
};

/** A fetch impl that serves `body` on GET ${ORIGIN}/api/tasks while online. */
const tasksApi = (state: { online: boolean }, body: unknown) => async ({ url, method }: { url: string; method: string }) => {
    if (!state.online) throw new TypeError('fetch failed (offline)');
    if (method === 'GET' && url === `${ORIGIN}/api/tasks`) return jsonResponse(body);
    if (method !== 'GET' && url === `${ORIGIN}/api/tasks`) return jsonResponse({ success: true, data: { id: 'created' } });
    return jsonResponse({ success: true, data: {} });
};

// ── Tests ──────────────────────────────────────────────────────────────────

describe('sw.js — isolation des partitions par compte', () => {
    it('A puis B : B ne lit jamais le cache de A (partition purgée au changement)', async () => {
        const state = { online: true };
        const world = createWorld({ fetchImpl: tasksApi(state, { success: true, data: [{ title: 'secret de A' }] }) });

        await setUser(world, 'user-a', 'family-a');
        const live = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(live?.status).toBe(200);
        expect(await world.caches.has(partitionOf('family-a'))).toBe(true);

        // B takes over the device: A's partition is purged.
        await setUser(world, 'user-b', 'family-b');
        expect(await world.caches.has(partitionOf('family-a'))).toBe(false);
        expect(await world.caches.has(partitionOf('family-b'))).toBe(false);

        // Offline, B asks the very same URL: explicit 503, zero A data.
        state.online = false;
        const offline = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(offline?.status).toBe(503);
        expect(offline?.headers.get(CACHE_MARKER_HEADER)).toBe(CACHE_MARKER_OFFLINE);
        const body = await offline?.json();
        expect(body).toMatchObject({ success: false, error: 'offline', offline: true });
        expect(JSON.stringify(body)).not.toContain('secret de A');
    });

    it('deux comptes d’une même famille ne partagent pas leurs entrées (clé par compte)', async () => {
        const state = { online: true };
        const world = createWorld({ fetchImpl: tasksApi(state, { success: true, data: ['données de A'] }) });

        await setUser(world, 'user-a', 'family-shared');
        await world.request({ url: `${ORIGIN}/api/tasks` });

        // Same family: the partition survives the switch…
        await setUser(world, 'user-b', 'family-shared');
        expect(await world.caches.has(partitionOf('family-shared'))).toBe(true);

        // …but entries are keyed per account: offline, B does not read A's entry.
        state.online = false;
        const offline = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(offline?.status).toBe(503);
        expect(JSON.stringify(await offline?.json())).not.toContain('données de A');
    });

    it('sans identité synchronisée, aucune partition n’est lue ni écrite', async () => {
        const state = { online: true };
        const world = createWorld({ fetchImpl: tasksApi(state, { success: true, data: ['live'] }) });

        const live = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(live?.status).toBe(200);
        expect(await world.partitionNames()).toEqual([]);

        state.online = false;
        const offline = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(offline?.status).toBe(503);
    });

    it('une réponse réseau en erreur n’est pas mise en cache', async () => {
        const world = createWorld({
            fetchImpl: async () => jsonResponse({ success: false, error: 'boom' }, 500),
        });
        await setUser(world, 'user-a', 'family-a');
        const response = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(response?.status).toBe(500);
        const partition = await world.caches.open(partitionOf('family-a'));
        expect(partition.store.size).toBe(0);
    });
});

describe('sw.js — Cache-Control no-store est appliqué par le worker', () => {
    it('ne stocke pas une réponse réseau no-store et supprime une ancienne copie de la même URL', async () => {
        const url = `${ORIGIN}/api/display/token`;
        const world = createWorld({
            fetchImpl: async () => new Response(JSON.stringify({ secret: 'live' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json', 'Cache-Control': 'No-Store' },
            }),
        });
        await setUser(world, 'user-a', 'family-a');
        const cache = await world.caches.open(partitionOf('family-a'));
        await cache.put(accountCacheKey(url, 'user-a'), jsonResponse({ secret: 'legacy' }));

        const response = await world.request({ url });
        expect(response?.status).toBe(200);
        expect(await response?.json()).toEqual({ secret: 'live' });
        expect(cache.store.size).toBe(0);
    });

    it('refuse hors ligne une ancienne entrée no-store, la supprime et répond 503', async () => {
        const url = `${ORIGIN}/api/integrations/immich/photo`;
        const world = createWorld(); // offline fetch
        await setUser(world, 'user-a', 'family-a');
        const cache = await world.caches.open(partitionOf('family-a'));
        await cache.put(accountCacheKey(url, 'user-a'), new Response(JSON.stringify({ secret: 'legacy' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, NO-STORE' },
        }));

        const response = await world.request({ url });
        expect(response?.status).toBe(503);
        const body = await response?.json();
        expect(body).toMatchObject({ success: false, error: 'offline' });
        expect(JSON.stringify(body)).not.toContain('legacy');
        expect(cache.store.size).toBe(0);
    });

    it('conserve le cache offline des réponses private, no-cache ordinaires', async () => {
        const state = { online: true };
        const url = `${ORIGIN}/api/tasks`;
        const world = createWorld({
            fetchImpl: async () => {
                if (!state.online) throw new TypeError('offline');
                return new Response(JSON.stringify({ success: true, data: ['cached'] }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-cache' },
                });
            },
        });
        await setUser(world, 'user-a', 'family-a');
        expect((await world.request({ url }))?.status).toBe(200);

        state.online = false;
        const offline = await world.request({ url });
        expect(offline?.status).toBe(200);
        expect(offline?.headers.get(CACHE_MARKER_HEADER)).toBe(CACHE_MARKER_OFFLINE);
        expect(await offline?.json()).toEqual({ success: true, data: ['cached'] });
    });
});

describe('sw.js — lecture hors ligne dans la partition active', () => {
    it('sert le cache avec le marqueur offline et la date de mise en cache', async () => {
        const state = { online: true };
        const world = createWorld({ fetchImpl: tasksApi(state, { success: true, data: [1, 2, 3] }) });
        await setUser(world, 'user-a', 'family-a');

        const live = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(live?.headers.get(CACHE_MARKER_HEADER)).toBeNull();

        state.online = false;
        const offline = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(offline?.status).toBe(200);
        expect(offline?.headers.get(CACHE_MARKER_HEADER)).toBe(CACHE_MARKER_OFFLINE);
        const cachedAt = offline?.headers.get(CACHE_DATE_HEADER);
        expect(cachedAt).toBeTruthy();
        expect(Number.isNaN(Date.parse(cachedAt ?? ''))).toBe(false);
        expect(await offline?.json()).toEqual({ success: true, data: [1, 2, 3] });
    });

    it('network-first : en ligne, la réponse réseau prime et rafraîchit le cache', async () => {
        const state = { online: true };
        let served = 'v1';
        const world = createWorld({
            fetchImpl: async ({ url, method }) => {
                if (!state.online) throw new TypeError('fetch failed (offline)');
                if (method === 'GET' && url === `${ORIGIN}/api/tasks`) {
                    return jsonResponse({ success: true, data: [served] });
                }
                return jsonResponse({ success: true });
            },
        });
        await setUser(world, 'user-a', 'family-a');
        await world.request({ url: `${ORIGIN}/api/tasks` });

        served = 'v2';
        const live = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(await live?.json()).toEqual({ success: true, data: ['v2'] });

        state.online = false;
        const offline = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(await offline?.json()).toEqual({ success: true, data: ['v2'] });
    });

    it('redémarrage du worker : l’identité persistée rétablit la partition hors ligne', async () => {
        const state = { online: true };
        const fetchImpl = tasksApi(state, { success: true, data: ['cached'] });
        const first = createWorld({ fetchImpl });
        await setUser(first, 'user-a', 'family-a');
        await first.request({ url: `${ORIGIN}/api/tasks` });

        // Browser restart: same caches, fresh worker state, no message yet.
        state.online = false;
        const second = createWorld({ fetchImpl, caches: first.caches });
        const offline = await second.request({ url: `${ORIGIN}/api/tasks` });
        expect(offline?.status).toBe(200);
        expect(offline?.headers.get(CACHE_MARKER_HEADER)).toBe(CACHE_MARKER_OFFLINE);
        expect(await offline?.json()).toEqual({ success: true, data: ['cached'] });
    });
});

describe('sw.js — logout et auth-expired purgent tout', () => {
    it('clear-user supprime toutes les partitions et l’identité persistée', async () => {
        const state = { online: true };
        const world = createWorld({ fetchImpl: tasksApi(state, { success: true, data: ['x'] }) });
        await setUser(world, 'user-a', 'family-a');
        await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(await world.caches.has(partitionOf('family-a'))).toBe(true);

        await clearUser(world);
        expect(await world.partitionNames()).toEqual([]);
        const meta = await world.caches.open(API_META_CACHE_NAME);
        expect(meta.store.size).toBe(0);

        // Offline afterwards: nothing left to serve.
        state.online = false;
        const offline = await world.request({ url: `${ORIGIN}/api/tasks` });
        expect(offline?.status).toBe(503);

        // And a restarted worker finds no persisted identity either.
        const restarted = createWorld({ fetchImpl: tasksApi(state, {}), caches: world.caches });
        const afterRestart = await restarted.request({ url: `${ORIGIN}/api/tasks` });
        expect(afterRestart?.status).toBe(503);
    });
});

describe('sw.js — /api/auth/** n’est jamais cachée', () => {
    it('les endpoints d’auth passent par le réseau et ne laissent aucune entrée', async () => {
        const state = { online: true };
        const world = createWorld({
            fetchImpl: async () => {
                if (!state.online) throw new TypeError('fetch failed (offline)');
                return jsonResponse({ success: true, data: { user: { id: 'user-a' } } });
            },
        });
        await setUser(world, 'user-a', 'family-a');

        for (const path of ['/api/auth/me', '/api/auth/config', '/api/auth/oidc/start', '/api/auth/dashboard-prefs']) {
            const live = await world.request({ url: `${ORIGIN}${path}` });
            expect(live?.status).toBe(200);
        }
        const partition = await world.caches.open(partitionOf('family-a'));
        expect(partition.store.size).toBe(0);

        state.online = false;
        for (const path of ['/api/auth/me', '/api/auth/config']) {
            const offline = await world.request({ url: `${ORIGIN}${path}` });
            expect(offline?.status).toBe(503);
            expect(await offline?.json()).toMatchObject({ success: false, offline: true });
        }
    });
});

describe('sw.js — écritures API hors ligne', () => {
    it('503 JSON explicite, rien en cache, rien en file d’attente', async () => {
        const state = { online: true };
        const world = createWorld({ fetchImpl: tasksApi(state, {}) });
        await setUser(world, 'user-a', 'family-a');

        // Online, the write reaches the network untouched.
        const live = await world.request({ url: `${ORIGIN}/api/tasks`, method: 'POST' });
        expect(live?.status).toBe(200);
        expect(await live?.json()).toMatchObject({ success: true });

        // Offline, the write answers an explicit 503 JSON.
        state.online = false;
        const offline = await world.request({ url: `${ORIGIN}/api/tasks`, method: 'POST' });
        expect(offline?.status).toBe(503);
        expect(offline?.headers.get('Content-Type')).toContain('application/json');
        expect(offline?.headers.get(CACHE_MARKER_HEADER)).toBe(CACHE_MARKER_OFFLINE);
        expect(await offline?.json()).toEqual({ success: false, error: 'offline', offline: true });

        // Nothing cached, nothing queued.
        const partition = await world.caches.open(partitionOf('family-a'));
        expect(partition.store.size).toBe(0);

        // Back online: the failed write is NOT replayed by itself.
        state.online = true;
        world.fetchMock.mockClear();
        await Promise.resolve();
        await Promise.resolve();
        expect(world.fetchMock).not.toHaveBeenCalled();
    });

    it('DELETE et PUT hors ligne répondent aussi 503', async () => {
        const state = { online: false };
        const world = createWorld({ fetchImpl: tasksApi(state, {}) });
        await setUser(world, 'user-a', 'family-a');
        for (const method of ['PUT', 'DELETE', 'PATCH']) {
            const response = await world.request({ url: `${ORIGIN}/api/tasks/123`, method });
            expect(response?.status).toBe(503);
            expect(await response?.json()).toMatchObject({ error: 'offline', offline: true });
        }
    });
});

describe('sw.js — shell et assets', () => {
    const shellFetch = (state: { online: boolean }) => async ({ url }: { url: string; method: string }) => {
        if (!state.online) throw new TypeError('fetch failed (offline)');
        if (url === `${ORIGIN}/index.html`) {
            return new Response('<html>shell v4</html>', { headers: { 'Content-Type': 'text/html' } });
        }
        if (url.endsWith('/assets/index-abc123.js')) {
            return new Response('console.log("v4")', { headers: { 'Content-Type': 'text/javascript' } });
        }
        return new Response('<html>page</html>', { headers: { 'Content-Type': 'text/html' } });
    };

    it('install : une URL en échec ne bloque pas les autres (puts individuels, pas addAll atomique)', async () => {
        const state = { online: true };
        const world = createWorld({
            // No /index.html in the manifest: the worker must auto-add it.
            precache: ['/assets/ok-1.js', '/assets/missing-404.js', '/assets/ok-2.js', '/assets/network-fail.js'],
            fetchImpl: async ({ url }) => {
                if (!state.online) throw new TypeError('fetch failed (offline)');
                if (url.endsWith('/assets/missing-404.js')) return new Response('nope', { status: 404 });
                if (url.endsWith('/assets/network-fail.js')) throw new TypeError('network error');
                if (url === `${ORIGIN}/index.html`) {
                    return new Response('<html>shell v4</html>', { headers: { 'Content-Type': 'text/html' } });
                }
                return new Response('js ok', { headers: { 'Content-Type': 'text/javascript' } });
            },
        });
        await world.install();

        // skipWaiting still runs, and every loadable URL is cached despite the
        // two failures (one 404, one network error).
        expect(world.skipWaiting).toHaveBeenCalled();
        const shell = await world.caches.open(SHELL_CACHE_NAME);
        expect(shell.store.size).toBe(3); // ok-1, ok-2 and the auto-added index.html
        const bodies = await cacheBodies(world, SHELL_CACHE_NAME);
        expect(bodies.join('')).toContain('<html>shell v4</html>');
        expect(bodies.join('')).not.toContain('nope');

        // Offline navigation still gets the shell.
        state.online = false;
        const nav = await world.request({ url: `${ORIGIN}/budget`, mode: 'navigate' });
        expect(nav?.status).toBe(200);
        expect(await nav?.text()).toBe('<html>shell v4</html>');
    });

    it('navigation hors ligne : repli sur le shell précaché', async () => {
        const state = { online: true };
        const world = createWorld({
            precache: ['/index.html', '/assets/index-abc123.js'],
            fetchImpl: shellFetch(state),
        });
        await world.install();
        await world.activate();

        state.online = false;
        const nav = await world.request({ url: `${ORIGIN}/budget`, mode: 'navigate' });
        expect(nav?.status).toBe(200);
        expect(await nav?.text()).toBe('<html>shell v4</html>');
    });

    it('navigation en ligne : le réseau prime', async () => {
        const state = { online: true };
        const world = createWorld({
            precache: ['/index.html'],
            fetchImpl: shellFetch(state),
        });
        await world.install();
        const nav = await world.request({ url: `${ORIGIN}/budget`, mode: 'navigate' });
        expect(await nav?.text()).toBe('<html>page</html>');
    });

    it('assets : cache-first, servis sans réseau quand ils sont précachés', async () => {
        const state = { online: true };
        const world = createWorld({
            precache: ['/index.html', '/assets/index-abc123.js'],
            fetchImpl: shellFetch(state),
        });
        await world.install();
        world.fetchMock.mockClear();

        state.online = false;
        const asset = await world.request({ url: `${ORIGIN}/assets/index-abc123.js` });
        expect(asset?.status).toBe(200);
        expect(await asset?.text()).toBe('console.log("v4")');
        expect(world.fetchMock).not.toHaveBeenCalled();
    });

    it('activation : purge les générations legacy mais conserve les partitions et les caches étrangers', async () => {
        const state = { online: true };
        const world = createWorld({ precache: ['/index.html'], fetchImpl: shellFetch(state) });

        // A previous generation and an existing partition, as a returning device has.
        const legacyShell = await world.caches.open(LEGACY_CACHE_NAMES[0]);
        await legacyShell.put(`${ORIGIN}/index.html`, new Response('old shell'));
        const legacyApi = await world.caches.open(LEGACY_CACHE_NAMES[1]);
        await legacyApi.put(`${ORIGIN}/api/tasks`, new Response('old api'));
        const partition = await world.caches.open(partitionOf('family-a'));
        await partition.put(`${ORIGIN}/api/tasks?__of_account=user-a`, new Response('kept'));
        const foreign = await world.caches.open('someone-elses-cache');
        await foreign.put(`${ORIGIN}/x`, new Response('foreign'));

        await world.install();
        await world.activate();

        expect(await world.caches.has(LEGACY_CACHE_NAMES[0])).toBe(false);
        expect(await world.caches.has(LEGACY_CACHE_NAMES[1])).toBe(false);
        expect(await world.caches.has(SHELL_CACHE_NAME)).toBe(true);
        // The partition survives activation: an offline reload finds it.
        expect(await world.caches.has(partitionOf('family-a'))).toBe(true);
        expect(await world.caches.has('someone-elses-cache')).toBe(true);
    });

    it('montée de génération : l’activation purge seulement les legacy nommés et préserve toute partition versionnée', async () => {
        const state = { online: true };
        const world = createWorld({ precache: ['/index.html'], fetchImpl: shellFetch(state) });

        // Explicit legacy caches (named in LEGACY_CACHE_NAMES): purged.
        const legacyShell = await world.caches.open(LEGACY_CACHE_NAMES[0]);
        await legacyShell.put(`${ORIGIN}/index.html`, new Response('old shell'));
        const legacyApi = await world.caches.open(LEGACY_CACHE_NAMES[1]);
        await legacyApi.put(`${ORIGIN}/api/tasks`, new Response('old api'));

        // Versioned partitions of ANY generation — including one from a
        // different generation than this worker (an upgrade/downgrade device):
        // activation must never delete them.
        const currentPartition = await world.caches.open(partitionOf('family-a'));
        await currentPartition.put(`${ORIGIN}/api/tasks?__of_account=user-a`, new Response('current data'));
        const otherGenName = 'openfamily-api-v5-user-family-z';
        const otherGen = await world.caches.open(otherGenName);
        await otherGen.put(`${ORIGIN}/api/tasks?__of_account=user-z`, new Response('other generation data'));

        await world.install();
        await world.activate();

        expect(await world.caches.has(LEGACY_CACHE_NAMES[0])).toBe(false);
        expect(await world.caches.has(LEGACY_CACHE_NAMES[1])).toBe(false);
        expect(await world.caches.has(partitionOf('family-a'))).toBe(true);
        expect(await world.caches.has(otherGenName)).toBe(true);
        expect(await cacheBodies(world, otherGenName)).toEqual(['other generation data']);
    });

    it('une API cross-origin n’alimente aucune partition', async () => {
        const state = { online: true };
        const world = createWorld({ fetchImpl: tasksApi(state, { success: true }) });
        await setUser(world, 'user-a', 'family-a');
        const response = await world.request({ url: 'https://other.example.com/api/tasks' });
        expect(response?.status).toBe(200);
        expect(await world.partitionNames()).toEqual([]);
    });
});

describe('sw.js — course de changement de compte (switch pendant le vol)', () => {
    // The identity must be captured when the request STARTS: if the worker
    // switches account while the network call (or the cache access) is in
    // flight, the answer belongs to the previous identity and must neither be
    // returned to the new session nor cached anywhere — explicit 503, once.

    it('réseau, familles différentes : le switch pendant le vol donne 503 et ne cache rien', async () => {
        const gate = deferred<Response>();
        const world = createWorld({ fetchImpl: () => gate.promise });
        await setUser(world, 'user-a', 'family-a');

        const handle = await flyRequest(world, { url: `${ORIGIN}/api/tasks`, headers: { Authorization: 'Bearer a' } });
        // B takes over while A's request is in flight (A's partition is purged).
        await setUser(world, 'user-b', 'family-b');
        gate.resolve(jsonResponse({ success: true, data: [{ title: 'secret de A' }] }));

        const response = await handle.settled;
        expect(response?.status).toBe(503);
        expect(response?.headers.get(CACHE_MARKER_HEADER)).toBe(CACHE_MARKER_OFFLINE);
        const body = JSON.stringify(await response?.json());
        expect(body).not.toContain('secret de A');
        // Nothing of A was cached, and B's partition holds nothing either.
        expect(await world.caches.has(partitionOf('family-a'))).toBe(false);
        expect(await cacheBodies(world, partitionOf('family-b'))).toEqual([]);
    });

    it('réseau, même famille : le switch pendant le vol donne 503 sans entrée A dans la partition partagée', async () => {
        const gate = deferred<Response>();
        const world = createWorld({ fetchImpl: () => gate.promise });
        await setUser(world, 'user-a', 'family-shared');

        const handle = await flyRequest(world, { url: `${ORIGIN}/api/tasks`, headers: { Authorization: 'Bearer a' } });
        // Same family: the partition survives the switch, entries are per account.
        await setUser(world, 'user-b', 'family-shared');
        gate.resolve(jsonResponse({ success: true, data: ['secret de A'] }));

        const response = await handle.settled;
        expect(response?.status).toBe(503);
        expect(JSON.stringify(await response?.json())).not.toContain('secret de A');
        // The shared partition holds no A data under any key (B's included).
        expect(await cacheBodies(world, partitionOf('family-shared'))).toEqual([]);
    });

    it('offline, familles différentes : une entrée A n’est pas servie après le switch (lecture à cheval)', async () => {
        const state = { online: true };
        const world = createWorld({
            fetchImpl: async () => {
                if (!state.online) throw new TypeError('fetch failed (offline)');
                return jsonResponse({ success: true, data: ['secret de A'] });
            },
        });
        await setUser(world, 'user-a', 'family-a');
        await world.request({ url: `${ORIGIN}/api/tasks` }); // A's data is cached
        const partitionA = await world.caches.open(partitionOf('family-a'));
        expect(partitionA.store.size).toBe(1);

        // Block the cache read so the switch lands in the middle of it.
        const matchEntered = deferred<void>();
        const matchRelease = deferred<void>();
        partitionA.matchHook = () => matchEntered.resolve();
        partitionA.matchGate = matchRelease.promise;

        state.online = false;
        const handle = world.startRequest({ url: `${ORIGIN}/api/tasks` });
        await matchEntered.promise; // the worker is reading A's partition
        await setUser(world, 'user-b', 'family-b'); // switch mid-read (purges A)
        matchRelease.resolve();

        const response = await handle.settled;
        expect(response?.status).toBe(503);
        expect(JSON.stringify(await response?.json())).not.toContain('secret de A');
        expect(await world.caches.has(partitionOf('family-a'))).toBe(false);
    });

    it('offline, même famille : après le switch, ni l’entrée A ni l’entrée B n’est servie pour la requête de A', async () => {
        const state = { online: true };
        let gate: Deferred<Response> | null = null;
        const world = createWorld({
            fetchImpl: async ({ headers }) => {
                if (gate) return gate.promise;
                if (!state.online) throw new TypeError('fetch failed (offline)');
                const who = headers?.Authorization === 'Bearer b' ? 'data of B' : 'data of A';
                return jsonResponse({ success: true, data: [who] });
            },
        });
        // B was active earlier: its entry exists under B's key.
        await setUser(world, 'user-b', 'family-shared');
        await world.request({ url: `${ORIGIN}/api/tasks`, headers: { Authorization: 'Bearer b' } });
        // A is active now: its entry exists under A's key, same partition.
        await setUser(world, 'user-a', 'family-shared');
        await world.request({ url: `${ORIGIN}/api/tasks`, headers: { Authorization: 'Bearer a' } });
        const partition = await world.caches.open(partitionOf('family-shared'));
        expect(partition.store.size).toBe(2);

        // A starts a request, the worker switches to B mid-flight, network dies.
        gate = deferred<Response>();
        const handle = await flyRequest(world, { url: `${ORIGIN}/api/tasks`, headers: { Authorization: 'Bearer a' } }, 3);
        await setUser(world, 'user-b', 'family-shared');
        state.online = false;
        gate.reject(new TypeError('fetch failed (offline)'));

        const response = await handle.settled;
        expect(response?.status).toBe(503);
        const body = JSON.stringify(await response?.json());
        expect(body).not.toContain('data of A');
        expect(body).not.toContain('data of B');
    });

    it('double switch A→B→A pendant le vol : 503 aussi (la génération compte, pas seulement la valeur)', async () => {
        const gate = deferred<Response>();
        const world = createWorld({ fetchImpl: () => gate.promise });
        await setUser(world, 'user-a', 'family-a');

        const handle = await flyRequest(world, { url: `${ORIGIN}/api/tasks` });
        await setUser(world, 'user-b', 'family-b');
        await setUser(world, 'user-a', 'family-a'); // back to A: same value, new generation
        gate.resolve(jsonResponse({ success: true, data: ['secret de A'] }));

        const response = await handle.settled;
        expect(response?.status).toBe(503);
        expect(JSON.stringify(await response?.json())).not.toContain('secret de A');
        expect(await cacheBodies(world, partitionOf('family-a'))).toEqual([]);
    });

    it('switch pendant l’écriture cache : l’entrée est annulée par compensation', async () => {
        const gate = deferred<Response>();
        const world = createWorld({ fetchImpl: () => gate.promise });
        await setUser(world, 'user-a', 'family-shared');
        const partition = await world.caches.open(partitionOf('family-shared'));
        const putEntered = deferred<void>();
        const putRelease = deferred<void>();
        partition.putHook = () => putEntered.resolve();
        partition.putGate = putRelease.promise;

        const handle = await flyRequest(world, { url: `${ORIGIN}/api/tasks` });
        gate.resolve(jsonResponse({ success: true, data: ['secret de A'] }));
        await putEntered.promise; // the worker is inside cache.put, blocked
        await setUser(world, 'user-b', 'family-shared'); // switch mid-write
        putRelease.resolve();

        const response = await handle.settled;
        expect(response?.status).toBe(503);
        // The late write was undone: no A data survives in the shared partition.
        expect(await cacheBodies(world, partitionOf('family-shared'))).toEqual([]);
    });

    it('sans switch, le vol normal est inchangé : réponse réseau servie et cachée sous l’identité capturée', async () => {
        const gate = deferred<Response>();
        const world = createWorld({ fetchImpl: () => gate.promise });
        await setUser(world, 'user-a', 'family-a');

        const handle = await flyRequest(world, { url: `${ORIGIN}/api/tasks` });
        gate.resolve(jsonResponse({ success: true, data: ['data of A'] }));

        const response = await handle.settled;
        expect(response?.status).toBe(200);
        expect(await response?.json()).toEqual({ success: true, data: ['data of A'] });
        expect((await cacheBodies(world, partitionOf('family-a'))).join('')).toContain('data of A');
    });
});

describe('sw.js — networkOnly (auth + écritures) : garde de session', () => {
    // networkOnly never caches, but an answer can still arrive after a logout
    // or an account switch and be handed to the new session's caller. The same
    // capture/generation guard as networkFirstApi answers an explicit 503 then.

    it('logout pendant une écriture différée : la réponse A n’est jamais returned', async () => {
        const gate = deferred<Response>();
        const world = createWorld({ fetchImpl: () => gate.promise });
        await setUser(world, 'user-a', 'family-a');

        const handle = await flyRequest(world, { url: `${ORIGIN}/api/tasks`, method: 'POST' });
        await clearUser(world); // logout while the write is in flight
        gate.resolve(jsonResponse({ success: true, data: { id: 'created-by-A' } }));

        const response = await handle.settled;
        expect(response?.status).toBe(503);
        expect(response?.headers.get(CACHE_MARKER_HEADER)).toBe(CACHE_MARKER_OFFLINE);
        expect(JSON.stringify(await response?.json())).not.toContain('created-by-A');
    });

    it('switch A→B pendant un appel auth différé : la réponse A n’est jamais returned', async () => {
        const gate = deferred<Response>();
        const world = createWorld({ fetchImpl: () => gate.promise });
        await setUser(world, 'user-a', 'family-a');

        const handle = await flyRequest(world, { url: `${ORIGIN}/api/auth/me` });
        await setUser(world, 'user-b', 'family-b'); // switch while /me is in flight
        gate.resolve(jsonResponse({ success: true, data: { user: { id: 'user-a', email: 'a@example.org' } } }));

        const response = await handle.settled;
        expect(response?.status).toBe(503);
        const body = JSON.stringify(await response?.json());
        expect(body).not.toContain('user-a');
        expect(body).not.toContain('a@example.org');
    });

    it('contrôle sans switch : login depuis session nulle et écriture online passent inchangés', async () => {
        const world = createWorld({
            fetchImpl: async ({ url, method }) => {
                if (url === `${ORIGIN}/api/auth/login`) {
                    return jsonResponse({ success: true, data: { token: 'tok-b', user: { id: 'user-b' } } });
                }
                if (method === 'POST') return jsonResponse({ success: true, data: { id: 'created' } }, 201);
                return jsonResponse({ success: true, data: {} });
            },
        });
        // Signed out (no identity synced): the login answer must flow — the
        // identity message only follows the response processing in the app.
        const login = await world.request({ url: `${ORIGIN}/api/auth/login`, method: 'POST' });
        expect(login?.status).toBe(200);
        expect(await login?.json()).toMatchObject({ data: { token: 'tok-b' } });

        // Online write with an active identity, no switch mid-flight.
        await setUser(world, 'user-b', 'family-b');
        const write = await world.request({ url: `${ORIGIN}/api/tasks`, method: 'POST' });
        expect(write?.status).toBe(201);
        expect(await write?.json()).toMatchObject({ data: { id: 'created' } });
    });

    it('offline reload : /api/auth/me répond 503 puis le restore du cached user réactive sa partition', async () => {
        const state = { online: true };
        const fetchImpl = tasksApi(state, { success: true, data: ['data of A'] });
        const first = createWorld({ fetchImpl });
        await setUser(first, 'user-a', 'family-a');
        await first.request({ url: `${ORIGIN}/api/tasks` }); // A's data cached

        // Browser restart, offline: the worker restores its identity from meta.
        state.online = false;
        const second = createWorld({ fetchImpl, caches: first.caches });
        const me = await second.request({ url: `${ORIGIN}/api/auth/me` });
        expect(me?.status).toBe(503);
        expect(await me?.json()).toMatchObject({ success: false, offline: true });

        // The app restores the cached user and re-syncs the SAME identity:
        // no generation bump, the partition stays readable offline.
        await setUser(second, 'user-a', 'family-a');
        const tasks = await second.request({ url: `${ORIGIN}/api/tasks` });
        expect(tasks?.status).toBe(200);
        expect(tasks?.headers.get(CACHE_MARKER_HEADER)).toBe(CACHE_MARKER_OFFLINE);
        expect(await tasks?.json()).toEqual({ success: true, data: ['data of A'] });
    });
});

describe('sw.js — poussées liées à la session active', () => {
    const identity = { userId: 'user-a', familyOwnerId: 'family-a' };
    const validPayload = (extra: Record<string, unknown> = {}) => ({
        title: 'Titre',
        body: 'Message',
        url: '/tasks',
        ...identity,
        ...extra,
    });

    it('JSON invalide, null, scalaire ou tableau : aucun crash et aucune notification', async () => {
        const world = createWorld({});
        await setUser(world, identity.userId, identity.familyOwnerId);
        await expect(world.push('{not-json', { jsonThrows: true })).resolves.toBeUndefined();
        for (const payload of [null, 42, 'texte', [], undefined]) {
            await expect(world.push(payload)).resolves.toBeUndefined();
        }
        expect(world.showNotification).not.toHaveBeenCalled();
    });

    it('exige une identité exacte : legacy, autre compte, autre famille ou session fermée refusés', async () => {
        const world = createWorld({});
        await world.push(validPayload());
        expect(world.showNotification).not.toHaveBeenCalled();

        await setUser(world, identity.userId, identity.familyOwnerId);
        await world.push({ title: 'Legacy', body: 'Sans identité' });
        await world.push(validPayload({ userId: 'user-b' }));
        await world.push(validPayload({ familyOwnerId: 'family-b' }));
        expect(world.showNotification).not.toHaveBeenCalled();

        await world.push(validPayload());
        expect(world.showNotification).toHaveBeenCalledTimes(1);
        const [title, options] = world.showNotification.mock.calls[0] as [string, { data: unknown }];
        expect(title).toBe('Titre');
        expect(options.data).toEqual({ url: '/tasks', ...identity });

        await clearUser(world);
        await world.push(validPayload());
        expect(world.showNotification).toHaveBeenCalledTimes(1);
    });

    it('préserve le premier SET_USER, puis désabonne au logout/changement de compte prouvé', async () => {
        const world = createWorld({ pushSubscription: true });
        // previous=null may be an evicted meta cache, not a logout: keeping the
        // subscription is safe because payload and click identities fail closed.
        await setUser(world, 'user-a', 'family-a');
        expect(world.pushUnsubscribe).not.toHaveBeenCalled();

        world.setPushSubscription(true);
        await setUser(world, 'user-a', 'family-a');
        expect(world.pushUnsubscribe).not.toHaveBeenCalled();

        // Same account joining/leaving a family keeps the browser subscription;
        // new sends carry the new family and old-family pushes fail closed.
        await setUser(world, 'user-a', 'family-new');
        expect(world.pushUnsubscribe).not.toHaveBeenCalled();

        world.setPushSubscription(true);
        await setUser(world, 'user-b', 'family-new');
        expect(world.pushUnsubscribe).toHaveBeenCalledTimes(1);

        world.setPushSubscription(true);
        await clearUser(world);
        expect(world.pushUnsubscribe).toHaveBeenCalledTimes(2);
    });

    it('CLEAR_USER nettoie aussi un abonnement orphelin quand previous est déjà null', async () => {
        const world = createWorld({ pushSubscription: true });
        await clearUser(world);
        expect(world.pushUnsubscribe).toHaveBeenCalledTimes(1);
    });

    it('ferme les notifications déjà visibles des autres comptes/legacy, puis toutes au logout', async () => {
        const world = createWorld({});
        await setUser(world, 'user-a', 'family-a');
        const mine = { data: { ...identity }, close: vi.fn() };
        const other = {
            data: { userId: 'user-b', familyOwnerId: 'family-b' },
            close: vi.fn(),
        };
        const legacy = { data: { url: '/legacy' }, close: vi.fn() };
        world.setDisplayedNotifications([mine, other, legacy]);

        await setUser(world, 'user-b', 'family-b');
        expect(mine.close).toHaveBeenCalledTimes(1);
        expect(legacy.close).toHaveBeenCalledTimes(1);
        expect(other.close).not.toHaveBeenCalled();

        await clearUser(world);
        expect(other.close).toHaveBeenCalledTimes(1);
    });

    it('un resync de la même identité conserve une notification valide et purge une legacy', async () => {
        const world = createWorld({});
        await setUser(world, identity.userId, identity.familyOwnerId);
        const mine = { data: { ...identity }, close: vi.fn() };
        const legacy = { data: { url: '/legacy' }, close: vi.fn() };
        world.setDisplayedNotifications([mine, legacy]);

        await setUser(world, identity.userId, identity.familyOwnerId);
        expect(mine.close).not.toHaveBeenCalled();
        expect(legacy.close).toHaveBeenCalledTimes(1);
    });
});

describe('sw.js — notificationclick : identité puis validation locale de l’URL', () => {
    const identity = { userId: 'user-a', familyOwnerId: 'family-a' };
    const data = (url: unknown) => ({ url, ...identity });

    it('URL externe, protocol-relative, backslash et contrôles refusés → /', async () => {
        const world = createWorld({});
        await setUser(world, identity.userId, identity.familyOwnerId);
        world.clients.matchAll.mockResolvedValue([]);

        const refused: unknown[] = [
            'https://evil.example/phish',
            'http://evil.example',
            '//evil.example/phish',
            '/\\evil.example',
            '/foo\\bar',
            '/budget\r\nInjected: 1',
            '/budget\u0000',
            'javascript:alert(1)',
            42,
            null,
            undefined,
        ];
        for (const url of refused) {
            world.clients.openWindow.mockClear();
            await world.click(data(url));
            expect(world.clients.openWindow).toHaveBeenCalledWith('/');
            expect(world.clients.openWindow).not.toHaveBeenCalledWith(url);
        }

        const client = { focus: vi.fn(), navigate: vi.fn() };
        world.clients.matchAll.mockResolvedValue([client]);
        await world.click(data('//evil.example/phish'));
        expect(client.navigate).toHaveBeenCalledWith('/');
        expect(client.navigate).not.toHaveBeenCalledWith('//evil.example/phish');

        await world.push({
            title: 'T',
            body: 'B',
            url: 'https://evil.example/phish',
            ...identity,
        });
        const options = world.showNotification.mock.calls[0][1] as { data: { url: string } };
        expect(options.data.url).toBe('/');
    });

    it('chemin interne conservé pour la même identité ; clic legacy ou autre compte ignoré', async () => {
        const world = createWorld({});
        const client = { focus: vi.fn(), navigate: vi.fn() };
        world.clients.matchAll.mockResolvedValue([client]);

        // Logged out and legacy/wrong-account clicks cannot focus a window.
        await world.click(data('/budget'));
        await setUser(world, identity.userId, identity.familyOwnerId);
        await world.click({ url: '/budget' });
        await world.click({ url: '/budget', userId: 'user-b', familyOwnerId: identity.familyOwnerId });
        await world.click(undefined);
        expect(client.focus).not.toHaveBeenCalled();
        expect(world.clients.openWindow).not.toHaveBeenCalled();

        const { close } = await world.click(data('/budget?year=2026'));
        expect(close).toHaveBeenCalled();
        expect(client.focus).toHaveBeenCalledTimes(1);
        expect(client.navigate).toHaveBeenCalledWith('/budget?year=2026');
        expect(world.clients.openWindow).not.toHaveBeenCalled();

        await world.push({ title: 'T', url: '/tasks', ...identity });
        const options = world.showNotification.mock.calls[0][1] as { data: { url: string } };
        expect(options.data.url).toBe('/tasks');
    });
});

describe('sw.js — protocole synchronisé avec lib/swCache.ts', () => {
    it('les constantes du worker sont celles du module client', () => {
        expect(SW_SOURCE).toContain(`const SHELL_CACHE = '${SHELL_CACHE_NAME}'`);
        expect(SW_SOURCE).toContain(`const API_PARTITION_PREFIX = '${API_PARTITION_PREFIX}'`);
        expect(SW_SOURCE).toContain(`const META_CACHE = '${API_META_CACHE_NAME}'`);
        expect(SW_SOURCE).toContain(`const SET_USER_MESSAGE = '${SW_SET_USER_MESSAGE}'`);
        expect(SW_SOURCE).toContain(`const CLEAR_USER_MESSAGE = '${SW_CLEAR_USER_MESSAGE}'`);
        expect(SW_SOURCE).toContain(`const CACHE_MARKER_HEADER = '${CACHE_MARKER_HEADER}'`);
        expect(SW_SOURCE).toContain(`const CACHE_DATE_HEADER = '${CACHE_DATE_HEADER}'`);
        expect(SW_SOURCE).toContain(`const CACHE_MARKER_OFFLINE = '${CACHE_MARKER_OFFLINE}'`);
    });

    it('la liste des legacy purgés à l’activation est en miroir dans sw.js', () => {
        const line = SW_SOURCE.split('\n').find((l) => l.includes('const LEGACY_CACHE_NAMES'));
        expect(line).toBeTruthy();
        for (const name of LEGACY_CACHE_NAMES) {
            expect(line).toContain(`'${name}'`);
        }
        // No versioned partition prefix may appear in that purge list.
        expect(line).not.toContain(API_PARTITION_PREFIX);
    });

    it('le shell est bien en v4 et les legacy v3 sont reconnus comme app caches', () => {
        expect(SHELL_CACHE_NAME).toBe('openfamily-v4');
        for (const legacy of LEGACY_CACHE_NAMES) {
            expect(legacy.startsWith('openfamily-')).toBe(true);
            expect(legacy.startsWith(API_PARTITION_PREFIX)).toBe(false);
        }
    });
});
