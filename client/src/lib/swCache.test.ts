import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    API_CACHE_STATUS_EVENT,
    API_META_CACHE_NAME,
    API_PARTITION_PREFIX,
    CACHE_DATE_HEADER,
    CACHE_MARKER_HEADER,
    CACHE_MARKER_OFFLINE,
    LEGACY_CACHE_NAMES,
    SHELL_CACHE_NAME,
    SW_CLEAR_USER_MESSAGE,
    SW_SET_USER_MESSAGE,
    buildClearUserMessage,
    buildSetUserMessage,
    cachePartitionKey,
    clearLastApiCacheStatus,
    getLastApiCacheStatus,
    notifyApiCacheStatus,
    notifyApiResponse,
    readCacheMarker,
    syncSwUser,
} from './swCache';

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('cachePartitionKey', () => {
    it('utilise family_owner_id quand il existe (identité famille = req.userId serveur)', () => {
        expect(cachePartitionKey({ id: 'member-1', family_owner_id: 'owner-1' })).toBe('owner-1');
    });

    it('replie sur l:id du compte quand il est autonome', () => {
        expect(cachePartitionKey({ id: 'solo-1' })).toBe('solo-1');
        expect(cachePartitionKey({ id: 'solo-1', family_owner_id: null })).toBe('solo-1');
        expect(cachePartitionKey({ id: 'solo-1', family_owner_id: undefined })).toBe('solo-1');
    });

    it('deux comptes de la même famille partagent la partition, deux familles non', () => {
        const owner = cachePartitionKey({ id: 'owner-1', family_owner_id: 'owner-1' });
        const member = cachePartitionKey({ id: 'member-1', family_owner_id: 'owner-1' });
        const other = cachePartitionKey({ id: 'member-2', family_owner_id: 'owner-2' });
        expect(member).toBe(owner);
        expect(other).not.toBe(owner);
    });
});

describe('messages du protocole worker', () => {
    it('buildSetUserMessage porte le compte et la famille', () => {
        expect(buildSetUserMessage({ id: 'user-a', family_owner_id: 'family-a' })).toEqual({
            type: SW_SET_USER_MESSAGE,
            userId: 'user-a',
            familyOwnerId: 'family-a',
        });
    });

    it('buildClearUserMessage ne porte aucune identité', () => {
        expect(buildClearUserMessage()).toEqual({ type: SW_CLEAR_USER_MESSAGE });
    });

    it('les noms de caches sont ceux de la génération v4 partitionnée', () => {
        expect(SHELL_CACHE_NAME).toBe('openfamily-v4');
        expect(API_PARTITION_PREFIX).toBe('openfamily-api-v4-user-');
        expect(API_META_CACHE_NAME).toBe('openfamily-api-v4-meta');
        expect(LEGACY_CACHE_NAMES).toEqual(['openfamily-v3', 'openfamily-api-v3']);
    });
});

describe('syncSwUser', () => {
    it('ne fait rien sans service worker (demo, natif, navigateur non supporté)', () => {
        // Node expose un global navigator sans serviceWorker.
        expect(() => syncSwUser({ id: 'user-a' })).not.toThrow();
        expect(() => syncSwUser(null)).not.toThrow();
    });

    it('poste le message au worker contrôleur quand il existe', () => {
        const postMessage = vi.fn();
        vi.stubGlobal('navigator', {
            serviceWorker: {
                controller: { postMessage },
                ready: Promise.resolve({ active: { postMessage: vi.fn() } }),
            },
        });
        syncSwUser({ id: 'user-a', family_owner_id: 'family-a' });
        expect(postMessage).toHaveBeenCalledWith({
            type: SW_SET_USER_MESSAGE,
            userId: 'user-a',
            familyOwnerId: 'family-a',
        });
    });

    it('passe par la registration ready au premier chargement (pas de contrôleur)', async () => {
        const activePost = vi.fn();
        const controllerPost = vi.fn();
        vi.stubGlobal('navigator', {
            serviceWorker: {
                controller: null,
                ready: Promise.resolve({ active: { postMessage: activePost } }),
            },
        });
        syncSwUser({ id: 'user-b' });
        await Promise.resolve();
        await Promise.resolve();
        expect(controllerPost).not.toHaveBeenCalled();
        expect(activePost).toHaveBeenCalledWith({
            type: SW_SET_USER_MESSAGE,
            userId: 'user-b',
            familyOwnerId: 'user-b',
        });
    });

    it('null envoie le message de purge (logout / auth-expired)', () => {
        const postMessage = vi.fn();
        vi.stubGlobal('navigator', {
            serviceWorker: {
                controller: { postMessage },
                ready: Promise.resolve({ active: null }),
            },
        });
        syncSwUser(null);
        expect(postMessage).toHaveBeenCalledWith({ type: SW_CLEAR_USER_MESSAGE });
    });
});

describe('readCacheMarker', () => {
    it('lit le marqueur offline et la date de cache', () => {
        const headers = new Headers({
            [CACHE_MARKER_HEADER]: CACHE_MARKER_OFFLINE,
            [CACHE_DATE_HEADER]: '2026-12-31T10:00:00.000Z',
        });
        expect(readCacheMarker(headers)).toEqual({
            offline: true,
            cachedAt: '2026-12-31T10:00:00.000Z',
        });
    });

    it('une réponse live sans marqueur donne offline: false', () => {
        expect(readCacheMarker(new Headers())).toEqual({ offline: false, cachedAt: null });
    });

    it('ignore une valeur de marqueur inconnue', () => {
        expect(readCacheMarker(new Headers({ [CACHE_MARKER_HEADER]: 'something-else' }))).toEqual({
            offline: false,
            cachedAt: null,
        });
    });
});

describe('notifyApiCacheStatus / notifyApiResponse', () => {
    it('émet un événement window exploitable par un bandeau', () => {
        const dispatchEvent = vi.fn();
        vi.stubGlobal('window', { dispatchEvent });
        notifyApiCacheStatus({ offline: true, cachedAt: '2026-12-31T10:00:00.000Z', endpoint: '/api/tasks' });
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        const event = dispatchEvent.mock.calls[0][0] as CustomEvent;
        expect(event.type).toBe(API_CACHE_STATUS_EVENT);
        expect(event.detail).toEqual({
            offline: true,
            cachedAt: '2026-12-31T10:00:00.000Z',
            endpoint: '/api/tasks',
        });
    });
	    it('une réponse live émet offline: false (le bandeau peut se masquer)', () => {
        const dispatchEvent = vi.fn();
        vi.stubGlobal('window', { dispatchEvent });
        notifyApiResponse(new Response('{}'), '/api/tasks');
        const event = dispatchEvent.mock.calls[0][0] as CustomEvent;
        expect(event.detail).toEqual({ offline: false, cachedAt: null, endpoint: '/api/tasks' });
    });

    it('notifyApiResponse lit les en-têtes de la réponse', () => {
        const dispatchEvent = vi.fn();
        vi.stubGlobal('window', { dispatchEvent });
        const response = new Response('{}', {
            headers: {
                [CACHE_MARKER_HEADER]: CACHE_MARKER_OFFLINE,
                [CACHE_DATE_HEADER]: '2026-12-31T10:00:00.000Z',
            },
        });
        notifyApiResponse(response, '/api/budget/entries');
        const event = dispatchEvent.mock.calls[0][0] as CustomEvent;
        expect(event.detail).toEqual({
            offline: true,
            cachedAt: '2026-12-31T10:00:00.000Z',
            endpoint: '/api/budget/entries',
        });
    });

    it('ne fait rien hors navigateur (pas de window)', () => {
        vi.stubGlobal('window', undefined);
        expect(() => notifyApiCacheStatus({ offline: true, cachedAt: null, endpoint: '/api/x' })).not.toThrow();
    });
});

describe('statut mémoïsé (getLastApiCacheStatus / clearLastApiCacheStatus)', () => {
    beforeEach(() => {
        clearLastApiCacheStatus();
    });

    it('vaut null tant qu aucun statut n a été émis', () => {
        expect(getLastApiCacheStatus()).toBeNull();
    });

    it('notifyApiCacheStatus mémoïse le statut même sans window (reload offline : /api/auth/me échoue avant le montage du bandeau)', () => {
        // Environnement node : pas de window, l'événement est sauté — mais le
        // mémo doit être lisible par un bandeau monté après coup.
        notifyApiCacheStatus({ offline: true, cachedAt: null, endpoint: '/api/auth/me' });
        expect(getLastApiCacheStatus()).toEqual({ offline: true, cachedAt: null, endpoint: '/api/auth/me' });
    });

    it('un statut live remplace le précédent (le bandeau peut se masquer)', () => {
        notifyApiCacheStatus({ offline: true, cachedAt: '2026-12-31T10:00:00.000Z', endpoint: '/api/tasks' });
        notifyApiCacheStatus({ offline: false, cachedAt: null, endpoint: '/api/tasks' });
        expect(getLastApiCacheStatus()).toEqual({ offline: false, cachedAt: null, endpoint: '/api/tasks' });
    });

    it('le mémo est mis à jour en plus du dispatch window', () => {
        const dispatchEvent = vi.fn();
        vi.stubGlobal('window', { dispatchEvent });
        notifyApiCacheStatus({ offline: true, cachedAt: null, endpoint: '/api/x' });
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        expect(getLastApiCacheStatus()?.endpoint).toBe('/api/x');
    });

    it('clearLastApiCacheStatus oublie le statut (changement de compte / partition)', () => {
        notifyApiCacheStatus({ offline: true, cachedAt: null, endpoint: '/api/auth/me' });
        clearLastApiCacheStatus();
        expect(getLastApiCacheStatus()).toBeNull();
    });
});
