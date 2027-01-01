import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';
import { parseTrustProxy } from '../src/app';

// The API's Cache-Control must stay compatible with the service worker's
// per-family offline partitions: the Cache API refuses to store `no-store`
// responses, so the API answers `private, no-cache` (never shared by a
// browser, yet storable by the worker in the signed-in family's partition).
// Routes with stricter needs keep their own `no-store`, and the OpenAPI
// document stays public documentation.

beforeAll(startSuite);
afterAll(stopSuite);
beforeEach(() => resetState());

describe('API Cache-Control (compatible avec le cache SW partitionné)', () => {
    it('répond private, no-cache sur les GET API authentifiés — jamais no-store', async () => {
        const bob = await registerWithPassword('bob@example.org');
        const response = await request(app).get('/api/tasks').set('Authorization', `Bearer ${bob.token}`);
        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('private, no-cache');
    });

    it('répond private, no-cache sur /api/auth/me (que le SW ne cache jamais)', async () => {
        const bob = await registerWithPassword('bob@example.org');
        const response = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${bob.token}`);
        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('private, no-cache');
    });

    it('marque aussi les réponses d’erreur private, no-cache', async () => {
        const response = await request(app).get('/api/tasks');
        expect(response.status).toBe(401);
        expect(response.headers['cache-control']).toBe('private, no-cache');
    });

    it('laisse no-store aux routes qui l’exigent (config de connexion)', async () => {
        const response = await request(app).get('/api/auth/config');
        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('no-store');
    });

    it('conserve le document OpenAPI en public, max-age=300', async () => {
        const response = await request(app).get('/api/openapi.json');
        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('public, max-age=300');
    });
});

describe('TRUST_PROXY (parseTrustProxy)', () => {
    it('défaut = 1 saut (le nginx du client), y compris vide ou espaces', () => {
        expect(parseTrustProxy(undefined)).toBe(1);
        expect(parseTrustProxy('')).toBe(1);
        expect(parseTrustProxy('   ')).toBe(1);
    });

    it('accepte un nombre de sauts', () => {
        expect(parseTrustProxy('2')).toBe(2);
        expect(parseTrustProxy('0')).toBe(0);
        expect(parseTrustProxy(' 3 ')).toBe(3);
    });

    it('accepte les booléens explicites', () => {
        expect(parseTrustProxy('true')).toBe(true);
        expect(parseTrustProxy('false')).toBe(false);
    });

    it('laisse passer les listes d’adresses de confiance', () => {
        expect(parseTrustProxy('10.0.0.0/8, 192.168.0.0/16')).toBe('10.0.0.0/8, 192.168.0.0/16');
        expect(parseTrustProxy('loopback, linklocal')).toBe('loopback, linklocal');
    });

    it('ne prend pas un flottant pour un nombre de sauts', () => {
        expect(parseTrustProxy('1.5')).toBe('1.5');
        expect(parseTrustProxy('-1')).toBe('-1');
    });
});
